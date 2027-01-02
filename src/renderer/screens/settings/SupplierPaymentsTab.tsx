// Supplier Payments tab — record payments to suppliers and view the
// running ledger. OWNER/FOUNDER only for recording; others can view.
//
// Two panels:
//   1. "Who do we owe?" — one row per supplier with the cached current
//      balance, lifetime received cost, lifetime paid, and last activity.
//   2. "Recent payments" — chronological log of supplier_payments, filterable
//      by supplier and date.

import { useEffect, useMemo, useState } from 'react';
import { counter } from '../../lib/ipc';
import { useSession } from '../../store/session';
import { useBankInUse } from '../../store/paymentSettings';
import { formatMoneyWithCurrency, parseCedisToPesewas } from '../../../shared/lib/money';
import type {
  SupplierCashPlacesResponse, SupplierInvoiceRow, SupplierPaymentRow, SupplierStatementRow,
} from '../../../shared/types/ipc';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '../../components/ui/dialog';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { formatDate } from '../../lib/dates';
import { paymentLabel } from '../../lib/labels';

interface AdminSupplier {
  id: string;
  name: string;
  active: boolean;
}

const PAYMENT_METHODS: Array<{ code: string; label: string; needsRef: boolean }> = [
  { code: 'CASH', label: 'Cash', needsRef: false },
  { code: 'MOMO_MTN', label: 'MTN Mobile Money', needsRef: true },
  { code: 'MOMO_VODAFONE', label: 'Telecel Cash', needsRef: true },
  { code: 'MOMO_AIRTELTIGO', label: 'AirtelTigo Money', needsRef: true },
  { code: 'BANK_TRANSFER', label: 'Bank transfer', needsRef: true },
];

export function SupplierPaymentsTab() {
  const myRole = useSession((s) => s.workerRole);
  const isAdmin = myRole === 'OWNER' || myRole === 'FOUNDER';

  const [statements, setStatements] = useState<SupplierStatementRow[]>([]);
  const [payments, setPayments] = useState<SupplierPaymentRow[]>([]);
  const [invoices, setInvoices] = useState<SupplierInvoiceRow[]>([]);
  const [suppliers, setSuppliers] = useState<AdminSupplier[]>([]);
  const [filterSupplier, setFilterSupplier] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [showRecord, setShowRecord] = useState<{ presetSupplierId?: string } | null>(null);

  async function refresh() {
    const [stmtRes, payRes, invRes, supRes] = await Promise.all([
      counter.listSupplierStatements({ includeInactive: false }),
      counter.listSupplierPayments({
        supplierId: filterSupplier || null, limit: 100,
      }),
      counter.listSupplierInvoices({ supplierId: filterSupplier || null, includePaid: false, limit: 100 }),
      counter.listSuppliersForAdmin(),
    ]);
    if (!stmtRes.success) { setError(stmtRes.error); return; }
    if (!payRes.success)  { setError(payRes.error); return; }
    if (!invRes.success)  { setError(invRes.error); return; }
    if (!supRes.success)  { setError(supRes.error); return; }
    setStatements(stmtRes.data.rows);
    setPayments(payRes.data.payments);
    setInvoices(invRes.data.invoices);
    setSuppliers(
      supRes.data.suppliers.map((s) => ({ id: s.id, name: s.name, active: s.active })),
    );
    setError(null);
  }

  useEffect(() => { void refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filterSupplier]);

  function flash(msg: string, kind: 'info' | 'error') {
    if (kind === 'info') { setInfo(msg); setError(null); setTimeout(() => setInfo(null), 4000); }
    else { setError(msg); setInfo(null); }
  }

  const totalOwed = useMemo(
    () => statements.reduce((s, r) => s + Math.max(0, r.currentBalancePesewas), 0),
    [statements],
  );

  return (
    <div className="flex flex-col gap-5">
      {/* Header + action */}
      <div className="flex items-center justify-between">
        <div className="text-sm text-text-tertiary">
          Total currently owed across suppliers:&nbsp;
          <span className="text-text-primary tabular-nums font-semibold">
            {formatMoneyWithCurrency(totalOwed)}
          </span>
        </div>
        <Button variant="primary"
          onClick={() => isAdmin && setShowRecord({})}
          disabled={!isAdmin}
          title={isAdmin ? '' : 'Only an owner or founder can record payments'}>
          + Record payment
        </Button>
      </div>

      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {info && <div className="bg-success/10 border border-success/40 text-success text-sm px-3 py-2 rounded">{info}</div>}

      {/* Statements: who do we owe? */}
      <section>
        <h3 className="text-base font-semibold text-text-primary mb-2">Supplier balances</h3>
        <div className="bg-bg-elevated rounded border border-border-subtle overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead className="text-right">Cached balance</TableHead>
                <TableHead className="text-right">Lifetime received</TableHead>
                <TableHead className="text-right">Lifetime paid</TableHead>
                <TableHead className="text-right">Open invoices</TableHead>
                <TableHead>Last receipt</TableHead>
                <TableHead>Last payment</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {statements.length === 0 && (
                <TableRow><TableCell colSpan={8} className="px-4 py-8 text-center text-text-tertiary">
                  No active suppliers. Add suppliers under the Suppliers tab.
                </TableCell></TableRow>
              )}
              {statements.map((r) => {
                const owe = r.currentBalancePesewas;
                return (
                  <TableRow key={r.supplierId}
                     >
                    <TableCell className="px-4 py-3 font-medium">{r.supplierName}</TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums">
                      <span className={
                        owe > 0 ? 'text-warning'
                        : owe < 0 ? 'text-success'
                        : 'text-text-tertiary'
                      }>
                        {formatMoneyWithCurrency(owe)}
                      </span>
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums text-text-secondary">
                      {formatMoneyWithCurrency(r.lifetimeReceivedCostPesewas)}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums text-text-secondary">
                      {formatMoneyWithCurrency(r.lifetimePaidPesewas)}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums">
                      <span className={r.overdueInvoiceCount > 0 ? 'text-danger' : 'text-text-secondary'}>
                        {r.openInvoiceCount}
                      </span>
                      {r.nextDueDate && <div className="text-xs text-text-tertiary">next {formatDate(r.nextDueDate)}</div>}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-text-tertiary text-xs">
                      {r.lastReceiptAt ? formatDate(r.lastReceiptAt) : '—'}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-text-tertiary text-xs">
                      {r.lastPaidAt ? formatDate(r.lastPaidAt) : '—'}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">
                      <Button size="sm"
                        onClick={() => isAdmin && setShowRecord({ presetSupplierId: r.supplierId })}
                        disabled={!isAdmin}>
                        Pay
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-text-tertiary mt-2 leading-relaxed">
          "Cached balance" is what the system currently believes we owe. Positive = we owe them,
          negative = we've overpaid / paid in advance. "Lifetime received" now comes from structured
          supplier invoice rows created by stock receipts.
        </p>
      </section>

      <section>
        <h3 className="text-base font-semibold text-text-primary mb-2">Open supplier invoices</h3>
        <div className="bg-bg-elevated rounded border border-border-subtle overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Supplier</TableHead>
                <TableHead>Due</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Outstanding</TableHead>
                <TableHead>Match</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.length === 0 && (
                <TableRow><TableCell colSpan={7} className="px-4 py-8 text-center text-text-tertiary">
                  No open supplier invoices.
                </TableCell></TableRow>
              )}
              {invoices.map((inv) => {
                const overdue = inv.dueDate && inv.dueDate < new Date().toISOString().slice(0, 10);
                return (
                  <TableRow key={inv.id}>
                    <TableCell className="px-4 py-3 font-mono">{inv.invoiceNumber}</TableCell>
                    <TableCell className="px-4 py-3">{inv.supplierName}</TableCell>
                    <TableCell className={`px-4 py-3 ${overdue ? 'text-danger' : 'text-text-secondary'}`}>
                      {inv.dueDate ? formatDate(inv.dueDate) : '—'}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums">{formatMoneyWithCurrency(inv.totalPesewas)}</TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums text-text-secondary">{formatMoneyWithCurrency(inv.totalPaidPesewas)}</TableCell>
                    <TableCell className="px-4 py-3 text-right tabular-nums text-warning">{formatMoneyWithCurrency(inv.outstandingPesewas)}</TableCell>
                    <TableCell className="px-4 py-3 text-text-tertiary text-xs">
                      {inv.purchaseOrderId ? `PO ${inv.purchaseOrderId.slice(-8)}` : 'receipt-only'}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>

      {/* Recent payments log */}
      <section>
        <div className="flex items-end justify-between mb-2">
          <h3 className="text-base font-semibold text-text-primary">Recent payments</h3>
          <label className="block">
            <span className="block text-xs text-text-tertiary mb-1">Filter by supplier</span>
            <NativeSelect className="min-w-56 h-9" value={filterSupplier} onChange={(e) => setFilterSupplier(e.target.value)}>
              <option value="">All suppliers</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactive)'}</option>
              ))}
            </NativeSelect>
          </label>
        </div>

        <div className="bg-bg-elevated rounded border border-border-subtle overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Supplier</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Approved by</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.length === 0 && (
                <TableRow><TableCell colSpan={7} className="px-4 py-8 text-center text-text-tertiary">
                  No payments recorded {filterSupplier ? 'for this supplier' : 'yet'}.
                </TableCell></TableRow>
              )}
              {payments.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="px-4 py-3 text-text-secondary">
                    {new Date(p.paidAt).toLocaleString(undefined, {
                      year: 'numeric', month: 'short', day: '2-digit',
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </TableCell>
                  <TableCell className="px-4 py-3 font-medium">{p.supplierName}</TableCell>
                  <TableCell className="px-4 py-3 text-right tabular-nums">
                    {formatMoneyWithCurrency(p.amountPesewas)}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-text-secondary">{paymentLabel(p.paymentMethod)}</TableCell>
                  <TableCell className="px-4 py-3 text-text-secondary">{p.paymentReference ?? '—'}</TableCell>
                  <TableCell className="px-4 py-3 text-text-secondary">{p.approvedByName}</TableCell>
                  <TableCell className="px-4 py-3 text-text-tertiary text-xs">
                    {p.allocatedPesewas > 0 ? `allocated ${formatMoneyWithCurrency(p.allocatedPesewas)}` : 'unallocated'}
                    {p.notes ? ` · ${p.notes}` : ''}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      {showRecord && (
        <RecordPaymentModal
          suppliers={suppliers.filter((s) => s.active)}
          presetSupplierId={showRecord.presetSupplierId}
          onClose={() => setShowRecord(null)}
          onSaved={async () => {
            setShowRecord(null);
            flash('Payment recorded.', 'info');
            await refresh();
          }}
        />
      )}
    </div>
  );
}

function RecordPaymentModal({
  suppliers, presetSupplierId, onClose, onSaved,
}: {
  suppliers: AdminSupplier[];
  presetSupplierId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [supplierId, setSupplierId] = useState(presetSupplierId ?? (suppliers[0]?.id ?? ''));
  const [amountStr, setAmountStr] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<string>('CASH');
  const bankInUse = useBankInUse();
  const [reference, setReference] = useState('');
  const [paidAtDate, setPaidAtDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const method = PAYMENT_METHODS.find((m) => m.code === paymentMethod)!;
  const needsRef = method.needsRef;

  // Cash has to say where it came from, so the right drawer expects less.
  const [cashPlaces, setCashPlaces] = useState<SupplierCashPlacesResponse | null>(null);
  const [cashFrom, setCashFrom] = useState('');
  useEffect(() => {
    void counter.supplierCashPlaces().then((r) => {
      if (r.success) setCashPlaces(r.data);
      else setErr(r.error);
    });
  }, []);
  // Before the books start only an open drawer matters; with none open, nothing to ask.
  const askCashFrom = paymentMethod === 'CASH' && !!cashPlaces?.places.length;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!supplierId) return setErr('Pick a supplier.');
    const amount = parseCedisToPesewas(amountStr);
    if (amount == null || amount <= 0) return setErr('Enter a valid amount in cedis (e.g. 250.00).');
    if (needsRef && !reference.trim()) return setErr(`${method.label} requires a reference number.`);

    if (paymentMethod === 'CASH' && !cashPlaces) return setErr('Still checking where the cash can come from. Try again in a moment.');
    if (askCashFrom && !cashFrom) return setErr('Choose where the cash came from.');
    const place = askCashFrom ? cashPlaces!.places[Number(cashFrom)] : undefined;

    setBusy(true);
    // Store paidAt as the chosen date at noon UTC so it sorts predictably
    // and doesn't accidentally fall into yesterday in any TZ.
    const paidAtISO = new Date(`${paidAtDate}T12:00:00Z`).toISOString();
    const r = await counter.recordSupplierPayment({
      supplierId,
      amountPesewas: amount,
      paymentMethod,
      paymentReference: reference.trim() || null,
      paidAt: paidAtISO,
      notes: notes.trim() || null,
      cashFromAccountId: place?.financialAccountId ?? null,
      cashFromShiftId: place?.shiftId ?? null,
    });
    setBusy(false);
    if (!r.success) return setErr(r.error);
    onSaved();
  }

  return (
    <Dialog onClose={onClose} busy={busy}>
      <DialogContent showCloseButton={false} render={<form onSubmit={submit} />} className="w-[min(32rem,calc(100%-2rem))] gap-4">
        <DialogTitle className="text-xl">Record supplier payment</DialogTitle>

        <Field label="Supplier">
          <NativeSelect value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            {suppliers.length === 0 && <option value="">No active suppliers — add one first</option>}
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </NativeSelect>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₵)">
            <Input autoFocus inputMode="decimal" placeholder="0.00"
              value={amountStr} onChange={(e) => setAmountStr(e.target.value)} className="font-mono tnum" />
          </Field>
          <Field label="Date paid">
            <Input type="date" value={paidAtDate}
              onChange={(e) => setPaidAtDate(e.target.value)} />
          </Field>
        </div>

        <Field label="Payment method">
          <NativeSelect value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
            {PAYMENT_METHODS.filter((m) => bankInUse || m.code !== 'BANK_TRANSFER').map((m) => (
              <option key={m.code} value={m.code}>{m.label}</option>
            ))}
          </NativeSelect>
        </Field>

        {askCashFrom && (
          <Field label="Where did the cash come from?">
            <NativeSelect value={cashFrom} onChange={(e) => setCashFrom(e.target.value)}>
              <option value="">Choose…</option>
              {cashPlaces!.places.map((place, index) => <option key={place.label} value={index}>{place.label}</option>)}
              {!cashPlaces!.booksStarted && <option value="other">Not from a till</option>}
            </NativeSelect>
          </Field>
        )}

        <Field label={<>Reference{needsRef ? '' : ' (optional)'}</>}>
          <Input value={reference} onChange={(e) => setReference(e.target.value)}
            placeholder={needsRef ? 'MoMo transaction ID, cheque #, etc.' : ''} />
        </Field>

        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </Field>

        {err && <FeedbackBanner>{err}</FeedbackBanner>}

        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || suppliers.length === 0}>
            {busy ? 'Saving…' : 'Record payment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
