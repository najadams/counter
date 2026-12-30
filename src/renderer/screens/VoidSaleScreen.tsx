// Recent sales and the same-day void workflow. A cashier's void is a request
// a senior approves; a supervisor, owner or founder voids and edits directly
// (a supervisor's shows on the owner's to-check list).

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCart } from '../store/cart';
import { counter } from '../lib/ipc';
import { AppHeader } from '../components/AppHeader';
import { ReceiptPrintModal } from '../components/ReceiptPrintModal';
import type { SaleReceipt } from '../../shared/lib/receipt';
import { formatMoney, formatMoneyWithCurrency, parseCedisToPesewas } from '../../shared/lib/money';
import type { SaleListRecentRequest, SaleSearchPayment, SaleSearchStatus } from '../../shared/types/ipc';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { useSession } from '../store/session';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { reviewStatusTone } from '../lib/tones';
import { Input } from '../components/ui/input';
import { Field } from '../components/ui/field';
import { NativeSelect } from '../components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';

interface RecentSale {
  id: string; createdAt: string; channel: string; totalPesewas: number;
  paymentMethod: string; workerName: string; customerName: string | null;
  voided: boolean; lineCount: number; cashPesewas: number;
  voidRequest: {
    id: string; status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'WITHDRAWN';
    reason: string; requestedAt: string; requesterId: string; requesterName: string;
    reviewedAt: string | null; reviewerName: string | null; reviewNote: string | null;
  } | null;
}

const PAGE_SIZE = 50;
/** The most rows the main process returns at once (MAX_SEARCH_LIMIT). */
const MAX_ROWS = 1000;

interface SaleFilters {
  /** YYYY-MM-DD, local; '' for no bound. */
  from: string;
  to: string;
  query: string;
  workerId: string;
  payment: '' | SaleSearchPayment;
  status: SaleSearchStatus;
  /** Cedis as typed. */
  total: string;
}

const NO_FILTERS: SaleFilters = { from: '', to: '', query: '', workerId: '', payment: '', status: 'ALL', total: '' };

function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Midnight at the start of a local YYYY-MM-DD, as an ISO instant. */
function dayStartIso(day: string, addDays = 0): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + addDays).toISOString();
}

function toRequest(f: SaleFilters): SaleListRecentRequest {
  const total = f.total.trim() ? parseCedisToPesewas(f.total) : null;
  return {
    from: f.from ? dayStartIso(f.from) : null,
    // The "to" day is included: stop at the next midnight.
    to: f.to ? dayStartIso(f.to, 1) : null,
    query: f.query.trim() || null,
    workerId: f.workerId || null,
    payment: f.payment || null,
    status: f.status,
    totalPesewas: total,
  };
}

function hasFilters(f: SaleFilters): boolean {
  return f.from !== '' || f.to !== '' || f.query.trim() !== '' || f.workerId !== ''
    || f.payment !== '' || f.status !== 'ALL' || f.total.trim() !== '';
}

/** Time alone for today's sales; date and time for older ones. */
function saleWhen(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (localDate(d) === localDate(new Date())) return time;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const date = d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  return `${date} ${time}`;
}

export default function VoidSaleScreen({ onExit, onDuplicate, onEdit, backLabel, startWith }: {
  onExit: () => void;
  /** Where Back goes, when it isn't Home. */
  backLabel?: string;
  /** Open already filtered: the sales behind a chart. Voided ones are left
   *  out, as the charts leave them out. */
  startWith?: { from: string; to: string; query: string };
  onDuplicate?: () => void;
  /** Edit opens the sale on the sale screen; this goes there. */
  onEdit?: () => void;
}) {
  const loadLines = useCart((s) => s.loadLines);
  const startEditing = useCart((s) => s.startEditing);
  const workerId = useSession((s) => s.workerId);
  const myName = useSession((s) => s.workerName);
  const role = useSession((s) => s.workerRole);
  // Seniors act directly: no request, no approval.
  const senior = role === 'SUPERVISOR' || role === 'OWNER' || role === 'FOUNDER';
  // Owners and founders void without a reason; everyone else gives one.
  const reasonOptional = role === 'OWNER' || role === 'FOUNDER';
  const [sales, setSales] = useState<RecentSale[]>([]);
  const [selected, setSelected] = useState<RecentSale | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [receiptDetail, setReceiptDetail] = useState<{
    receipt: SaleReceipt; amountPaidPesewas: number; amountOutstandingPesewas: number | null;
  } | null>(null);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);
  const [filters, setFilters] = useState<SaleFilters>(() => (startWith ? { ...NO_FILTERS, ...startWith, status: 'ACTIVE' } : NO_FILTERS));
  // The search box is debounced; the other filters apply at once.
  const [query, setQuery] = useState(startWith?.query ?? '');
  const [pages, setPages] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [workers, setWorkers] = useState<Array<{ id: string; name: string }>>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  // Answers can arrive out of order while someone types; keep the newest.
  const requestSeq = useRef(0);
  const workersLoaded = useRef(false);

  const totalInvalid = filters.total.trim() !== '' && parseCedisToPesewas(filters.total) === null;
  const datesInvalid = filters.from !== '' && filters.to !== '' && filters.to < filters.from;

  const refresh = useCallback(async () => {
    if (totalInvalid || datesInvalid) return;
    const seq = ++requestSeq.current;
    const r = await counter.searchSales({ ...toRequest(filters), limit: Math.min(PAGE_SIZE * pages, MAX_ROWS), includeWorkers: !workersLoaded.current });
    if (seq !== requestSeq.current) return;
    setLoading(false);
    if (!r.success) { setError(r.error); return; }
    setSales(r.data.sales);
    setHasMore(r.data.hasMore ?? false);
    if (r.data.workers) { workersLoaded.current = true; setWorkers(r.data.workers); }
  }, [filters, pages, totalInvalid, datesInvalid]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setFilters((f) => (f.query === query ? f : { ...f, query }));
    }, 250);
    return () => window.clearTimeout(t);
  }, [query]);

  // A new search starts again from the first page.
  function setFilter<K extends keyof SaleFilters>(key: K, value: SaleFilters[K]) {
    setFilters((f) => ({ ...f, [key]: value }));
    setPages(1);
  }
  useEffect(() => { setPages(1); }, [filters.query]);

  function setRange(from: string, to: string) {
    setFilters((f) => ({ ...f, from, to }));
    setPages(1);
  }

  function clearFilters() {
    setQuery('');
    setFilters(NO_FILTERS);
    setPages(1);
  }

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => void refresh(), 10_000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => { window.removeEventListener('focus', onFocus); window.clearInterval(poll); };
  }, [refresh]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F9' || e.key === 'Escape') {
        // Esc in the search box with text in it clears the text first.
        if (e.key === 'Escape' && e.target === searchRef.current && searchRef.current?.value) {
          e.preventDefault();
          setQuery('');
          setFilter('query', '');
          return;
        }
        e.preventDefault();
        if (selected) setSelected(null); else onExit();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, onExit]);

  const today = localDate(new Date());
  const yesterday = localDate(new Date(Date.now() - 86_400_000));
  const weekAgo = localDate(new Date(Date.now() - 6 * 86_400_000));
  const filtered = hasFilters({ ...filters, query });

  async function reprint(saleId: string) {
    // Open the on-screen receipt preview. Print sends it to the receipt
    // printer set in Settings (seniors), or opens the OS print dialog.
    setError(null);
    setInfo(null);
    setLoadingReceiptId(saleId);
    const r = await counter.getSaleReceipt(saleId);
    setLoadingReceiptId(null);
    if (!r.success) {
      setError(`Could not load receipt: ${r.error}`);
      return;
    }
    setReceiptDetail(r.data);
  }

  async function duplicate(saleId: string) {
    setError(null);
    const r = await counter.getSaleLines(saleId);
    if (!r.success) { setError(r.error); return; }
    const data = r.data;
    // A duplicate is a NEW sale, so it rings at today's prices, not the
    // original's snapshot prices — the backend refuses lines priced below
    // the current list (price floor), and stale prices would trip it.
    const repriced = await counter.repriceLines({
      channel: data.channel,
      lines: data.lines.map((l) => ({ productId: l.productId, unitId: l.unitId })),
    });
    if (!repriced.success) { setError(repriced.error); return; }
    const freshPrice = new Map(
      repriced.data.lines.map((l) => [`${l.productId}:${l.unitId ?? ''}`, l.unitPricePesewas]),
    );
    loadLines(
      data.lines.map((l) => {
        const price = freshPrice.get(`${l.productId}:${l.unitId ?? ''}`) ?? l.unitPricePesewas;
        return {
          productId: l.productId, sku: l.productSku, name: l.productName,
          unitId: l.unitId, unitName: l.unitName, factor: l.factor,
          basePricePesewas: price, unitPricePesewas: price,
          appliedTierId: null, appliedTierMinQuantity: null,
          quantity: l.quantity, unitsOnHand: l.unitsOnHand,
        };
      }),
      data.channel,
      data.customerId && data.customerName
        ? { id: data.customerId, displayName: data.customerName, phone: '', currentBalancePesewas: 0 }
        : null,
    );
    onDuplicate?.();
  }

  // Edit opens the sale in the cart exactly as rung (its own prices, not
  // today's), and the sale screen saves it as an edit (EditSaleModal.tsx).
  async function edit(sale: RecentSale) {
    setError(null); setInfo(null);
    const r = await counter.getSaleLines(sale.id);
    if (!r.success) { setError(r.error); return; }
    const data = r.data;
    startEditing(
      {
        saleId: sale.id, totalPesewas: sale.totalPesewas, workerName: sale.workerName,
        paymentMethod: sale.paymentMethod, customerName: sale.customerName,
        quantitiesOnly: !senior,
      },
      data.lines.map((l) => ({
        productId: l.productId, sku: l.productSku, name: l.productName,
        unitId: l.unitId, unitName: l.unitName, factor: l.factor,
        basePricePesewas: l.unitPricePesewas, unitPricePesewas: l.unitPricePesewas,
        appliedTierId: null, appliedTierMinQuantity: null,
        quantity: l.quantity, unitsOnHand: l.unitsOnHand, saleLineId: l.saleLineId,
      })),
      data.channel,
      data.customerId && data.customerName
        ? { id: data.customerId, displayName: data.customerName, phone: '', currentBalancePesewas: 0 }
        : null,
    );
    onEdit?.();
  }

  async function submitRequest() {
    if (!selected) return;
    setError(null);
    const res = await counter.saleVoidRequestCreate({
      saleId: selected.id, reason: reasonOptional ? '' : reason.trim(),
    });
    if (!res.success) { setError(res.error); return; }
    if (res.data.status === 'APPROVED') {
      const back = res.data.cashRefundPesewas
        ? ` Give the customer ${formatMoneyWithCurrency(res.data.cashRefundPesewas)} from ${res.data.refundDrawerName ? `${res.data.refundDrawerName}’s` : 'the'} drawer, and put the goods back on the shelf.`
        : ' Put the goods back on the shelf.';
      setInfo(`Voided receipt #${selected.id.slice(-8)}.${back}${role === 'SUPERVISOR' ? ' The owner will see this void on their list.' : ''}`);
      setSelected(null);
      setReason('');
      await refresh();
      return;
    }
    const refund = res.data.cashRefundPesewas
      ? ` Once approved, give the customer ${formatMoneyWithCurrency(res.data.cashRefundPesewas)} from ${res.data.refundDrawerName ? `${res.data.refundDrawerName}’s` : 'the'} drawer.`
      : '';
    setInfo(`Void request submitted for receipt #${selected.id.slice(-8)}. The sale remains valid until a senior worker approves it.${refund}`);
    setSelected(null);
    setReason('');
    await refresh();
  }

  async function withdraw(requestId: string) {
    setError(null);
    const result = await counter.saleVoidRequestWithdraw(requestId);
    if (!result.success) { setError(result.error); return; }
    setInfo(`Void request for receipt #${result.data.saleId.slice(-8)} was withdrawn. The sale remains valid.`);
    await refresh();
  }

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="Recent sales" onBack={onExit} backLabel={backLabel} />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-12 py-8 flex flex-col gap-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-text-secondary uppercase tracking-wider text-xs">Recent sales</h2>
          <span className="text-text-tertiary text-xs"><span className="kbd">F9</span> back</span>
        </div>
        {info && <div className="bg-bg-surface border border-success px-5 py-3 text-success text-sm">{info}</div>}
        <div className="panel p-4 flex flex-col gap-3" role="search" aria-label="Find a sale">
          <Field label="Search">
            <Input ref={searchRef} autoFocus type="search" value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Receipt number, customer name or phone, or product" />
          </Field>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
            <Field label="From">
              <Input type="date" className="font-mono tnum" value={filters.from} max={filters.to || undefined}
                onChange={(e) => setFilter('from', e.target.value)} />
            </Field>
            <Field label="To">
              <Input type="date" className="font-mono tnum" value={filters.to} min={filters.from || undefined}
                onChange={(e) => setFilter('to', e.target.value)} />
            </Field>
            <Field label="Worker">
              <NativeSelect value={filters.workerId} onChange={(e) => setFilter('workerId', e.target.value)}>
                <option value="">Everyone</option>
                {workers.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Payment">
              <NativeSelect value={filters.payment} onChange={(e) => setFilter('payment', e.target.value as SaleFilters['payment'])}>
                <option value="">Any</option>
                <option value="CASH">Cash</option>
                <option value="MOMO">MoMo</option>
                <option value="CREDIT">Pay later</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
              </NativeSelect>
            </Field>
            <Field label="Status">
              <NativeSelect value={filters.status} onChange={(e) => setFilter('status', e.target.value as SaleSearchStatus)}>
                <option value="ALL">All sales</option>
                <option value="ACTIVE">Not voided</option>
                <option value="PENDING_VOID">Void pending</option>
                <option value="VOIDED">Voided</option>
              </NativeSelect>
            </Field>
            <Field label="Total (GHS)">
              <Input inputMode="decimal" className="font-mono tnum" value={filters.total}
                aria-invalid={totalInvalid || undefined}
                onChange={(e) => setFilter('total', e.target.value)} placeholder="e.g. 24.00" />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <Button size="sm" aria-pressed={filters.from === today && filters.to === today} variant={filters.from === today && filters.to === today ? 'primary' : 'secondary'}
              onClick={() => setRange(today, today)}>Today</Button>
            <Button size="sm" aria-pressed={filters.from === yesterday && filters.to === yesterday} variant={filters.from === yesterday && filters.to === yesterday ? 'primary' : 'secondary'}
              onClick={() => setRange(yesterday, yesterday)}>Yesterday</Button>
            <Button size="sm" aria-pressed={filters.from === weekAgo && filters.to === today} variant={filters.from === weekAgo && filters.to === today ? 'primary' : 'secondary'}
              onClick={() => setRange(weekAgo, today)}>Last 7 days</Button>
            <Button size="sm" aria-pressed={filters.from === '' && filters.to === ''} variant={filters.from === '' && filters.to === '' ? 'primary' : 'secondary'}
              onClick={() => setRange('', '')}>All dates</Button>
            {filtered && <Button size="sm" variant="ghost" onClick={clearFilters}>Clear filters</Button>}
            <span className="ml-auto text-xs text-text-tertiary" aria-live="polite">
              {totalInvalid ? 'Type the total as an amount, e.g. 24 or 24.50.'
                : datesInvalid ? 'The "To" date is before the "From" date.'
                : loading ? 'Searching…'
                : `${sales.length}${hasMore ? '+' : ''} ${sales.length === 1 && !hasMore ? 'sale' : 'sales'}`}
            </span>
          </div>
        </div>
        {error && !selected && <FeedbackBanner>{error}</FeedbackBanner>}
        <div className="panel overflow-y-auto" style={{ maxHeight: '60vh' }}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>Channel · Payment</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="text-sm">
              {sales.map((s) => (
                <TableRow key={s.id} className={`border-t border-border ${s.voided ? 'text-text-tertiary' : ''} ${s.voidRequest?.status === 'PENDING' ? 'bg-warning/10' : ''}`}>
                  <TableCell className="px-4 py-3 font-mono tnum">
                    <span className="whitespace-nowrap">{saleWhen(s.createdAt)}</span>
                    <span className="text-text-tertiary ml-2 whitespace-nowrap">#{s.id.slice(-6)}</span>
                    {s.voidRequest && <div className="mt-1"><Badge tone={reviewStatusTone(s.voidRequest.status)}>{s.voidRequest.status.toLowerCase()}</Badge></div>}
                  </TableCell>
                  <TableCell className="px-4 py-3">{s.workerName}</TableCell>
                  <TableCell className="px-4 py-3">{s.channel} · {s.paymentMethod}{s.customerName ? ` · ${s.customerName}` : ''}</TableCell>
                  <TableCell className="px-4 py-3 text-right font-mono tnum">{formatMoney(s.totalPesewas)}</TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <div className="flex gap-2 justify-end">
                      <Button size="sm" className="text-text-tertiary"
                        onClick={() => void reprint(s.id)}
                        disabled={loadingReceiptId === s.id}>
                        {loadingReceiptId === s.id ? 'Loading…' : 'Print receipt'}
                      </Button>
                      <Button size="sm" className="text-text-tertiary"
                        onClick={() => void duplicate(s.id)}>
                        Duplicate
                      </Button>
                      {s.voided
                        ? <Badge tone="danger">Voided</Badge>
                        : s.voidRequest?.status === 'PENDING'
                        ? <>
                            <Badge tone="warning">Pending approval</Badge>
                            {s.voidRequest.requesterId === workerId && (
                              <Button variant="secondary" size="sm" onClick={() => void withdraw(s.voidRequest!.id)}>Withdraw</Button>
                            )}
                          </>
                        : <>
                            {/* A cashier edits their own sales from today (main checks the shift). */}
                            {(senior || (s.workerName === myName && localDate(new Date(s.createdAt)) === localDate(new Date()))) && (
                              <Button size="sm" onClick={() => void edit(s)}>
                                Edit
                              </Button>
                            )}
                            <Button variant="danger" size="sm"
                              onClick={() => { setSelected(s); setReason(''); setError(null); setInfo(null); }}>
                              {senior ? 'Void' : 'Submit void request'}
                            </Button>
                          </>}
                    </div>
                  </TableCell>
                </TableRow>
              )).flatMap((row, index) => {
                const sale = sales[index];
                return sale?.voidRequest && sale.voidRequest.status !== 'PENDING'
                  ? [row, <TableRow key={`${sale.id}-decision`} className="bg-bg-elevated/35"><TableCell colSpan={5} className="px-4 py-2 text-xs text-text-secondary">{sale.voidRequest.status === 'WITHDRAWN' ? `Withdrawn by ${sale.voidRequest.requesterName}.` : `${sale.voidRequest.status === 'APPROVED' ? 'Approved' : 'Declined'} by ${sale.voidRequest.reviewerName ?? 'senior worker'}${sale.voidRequest.reviewedAt ? ` on ${new Date(sale.voidRequest.reviewedAt).toLocaleString()}` : ''}.`}{sale.voidRequest.reviewNote ? ` ${sale.voidRequest.reviewNote}` : ''}</TableCell></TableRow>]
                  : [row];
              })}
              {sales.length === 0 && (
                <TableRow><TableCell colSpan={5} className="px-4 py-6 text-text-tertiary text-center">
                  {loading ? 'Searching…' : filtered ? 'No sales match these filters.' : 'No sales yet.'}
                </TableCell></TableRow>
              )}
              {hasMore && (
                <TableRow><TableCell colSpan={5} className="px-4 py-3 text-center">
                  {sales.length < MAX_ROWS
                    ? <Button size="sm" variant="secondary" onClick={() => setPages((p) => p + 1)}>Load {PAGE_SIZE} more</Button>
                    : <span className="text-xs text-text-tertiary">Showing the newest {MAX_ROWS}. Narrow the dates or search to find older sales.</span>}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {selected && (
          <div className="panel p-6 flex flex-col gap-4">
            <div>
              <div className="eyebrow">{senior ? 'Void now' : 'Same-day review'}</div>
              <h3 className="text-lg font-semibold mt-1">{senior ? 'Void' : 'Request void for'} receipt #{selected.id.slice(-8)}</h3>
            </div>
            <div className="text-text-tertiary text-sm">
              {selected.workerName} · {selected.channel} · {selected.paymentMethod} ·
              <span className="ml-2 font-mono tnum text-text-primary">{formatMoneyWithCurrency(selected.totalPesewas)}</span>
            </div>
            {!reasonOptional && (<>
              <label className="text-text-secondary text-xs uppercase tracking-wider">Reason (required)</label>
              <Input className="h-12 px-4"
                autoFocus value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. customer changed mind, wrong product, accidental double-scan" />
            </>)}
            {selected.cashPesewas > 0 && (
              <p className="text-sm text-text-secondary">
                {senior
                  ? <>Give the customer <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(selected.cashPesewas)}</span> cash back from the drawer.</>
                  : <>Once approved, the customer gets <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(selected.cashPesewas)}</span> cash back from your drawer.</>}
                {selected.cashPesewas < selected.totalPesewas && ' Anything on account comes off what the customer owes.'}
              </p>
            )}
            {error && <FeedbackBanner>{error}</FeedbackBanner>}
            <div className="flex gap-3">
              <Button size="lg" onClick={() => setSelected(null)}>Cancel</Button>
              <Button variant="primary"
                onClick={() => void submitRequest()}
                disabled={(!reasonOptional && (reason.trim().length < 3 || reason.trim().length > 200))}
                className="disabled:opacity-40">
                {senior ? 'Void sale' : 'Submit void request'}
              </Button>
            </div>
            <p className="text-xs text-warning">{senior
              ? `The sale is voided as soon as you confirm.${role === 'SUPERVISOR' ? ' The owner will see it on their list.' : ''}`
              : 'Do not hand over cash or put stock back yet. The original sale remains valid until approval.'}</p>
          </div>
        )}
      </main>

      {receiptDetail && (
        <ReceiptPrintModal
          receipt={receiptDetail.receipt}
          amountPaidPesewas={receiptDetail.amountPaidPesewas}
          amountOutstandingPesewas={receiptDetail.amountOutstandingPesewas}
          onClose={() => setReceiptDetail(null)}
        />
      )}
    </div>
  );
}
