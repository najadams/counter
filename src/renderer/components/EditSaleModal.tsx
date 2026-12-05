// EditSaleModal — a supervisor, owner or founder changes a sale that's
// already been rung (editSale in src/main/services/correctSale.ts).
//
// The sale is shown as one cart: every item it had, plus anything added,
// each with − / + buttons, its price each (typed over to change it) and a
// remove button. A removed item stays in the list, crossed out, with Put
// back. Searching adds a product: if it's already in the cart, its
// quantity goes up instead of a second row appearing.
//
// Saving voids the original and rings the edited sale in its place. When
// the total goes down, the server takes it off what's owed on account
// first, then gives cash back from the sale's drawer; MoMo and bank aren't
// refunded here. When it goes up, the extra is collected here.
//
// Owners and founders save without a reason. A supervisor says why: their
// edit goes on the owner's list.

import { MinusIcon, PlusIcon, Trash2Icon, Undo2Icon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { counter } from '../lib/ipc';
import { useBankInUse } from '../store/paymentSettings';
import { useSession } from '../store/session';
import { formatMoney, formatMoneyWithCurrency, parseCedisToPesewas } from '../../shared/lib/money';
import { FeedbackBanner } from './FeedbackBanner';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { Checkbox } from './ui/checkbox';

export interface EditableSale {
  id: string; channel: string; totalPesewas: number; workerName: string;
  paymentMethod: string; customerName: string | null;
}

type ExtraMethod = 'CASH' | 'MOMO_MTN' | 'MOMO_VODAFONE' | 'MOMO_AIRTELTIGO' | 'BANK_TRANSFER' | 'CREDIT';
const EXTRA_METHODS: Array<{ value: ExtraMethod; label: string }> = [
  { value: 'CASH', label: 'Cash' },
  { value: 'MOMO_MTN', label: 'MTN MoMo' },
  { value: 'MOMO_VODAFONE', label: 'Telecel Cash' },
  { value: 'MOMO_AIRTELTIGO', label: 'AirtelTigo Money' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CREDIT', label: 'Pay later (on account)' },
];
const methodLabel = (m: string) => EXTRA_METHODS.find((x) => x.value === m)?.label ?? m;

/** One item in the cart: from the original sale (saleLineId set) or added. */
interface CartRow {
  key: string;
  saleLineId: string | null;
  productId: string;
  unitId: string | null;
  name: string;
  unitName: string;
  /** On the original sale; 0 for an added item. */
  origQty: number;
  origPricePesewas: number;
  qty: number;
  /** Price each in cedis, as typed. */
  priceRaw: string;
}

type Hit = {
  id: string; name: string; sku: string; unitPricePesewas: number;
  defaultUnitId: string | null; defaultUnitName: string;
};

const cedis = (p: number) => (p / 100).toFixed(2);

export function EditSaleModal({ sale, onCancel, onDone }: {
  sale: EditableSale; onCancel: () => void; onDone: (msg: string) => void;
}) {
  const role = useSession((s) => s.workerRole);
  const reasonNeeded = role !== 'OWNER' && role !== 'FOUNDER';
  const [rows, setRows] = useState<CartRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reason, setReason] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<ExtraMethod>(() => {
    const m = EXTRA_METHODS.find((x) => x.value === sale.paymentMethod)?.value ?? 'CASH';
    return m === 'CREDIT' && !sale.customerName ? 'CASH' : m;
  });
  const [cashGivenRaw, setCashGivenRaw] = useState('');
  const [reference, setReference] = useState('');
  const [allowUnrecordedStock, setAllowUnrecordedStock] = useState(false);
  const offerBank = useBankInUse() || sale.paymentMethod === 'BANK_TRANSFER';

  useEffect(() => {
    void counter.getSaleLines(sale.id).then((r) => {
      if (r.success) {
        setRows(r.data.lines.map((l) => ({
          key: l.saleLineId, saleLineId: l.saleLineId, productId: l.productId, unitId: l.unitId ?? null,
          name: l.productName, unitName: l.unitName, origQty: l.quantity,
          origPricePesewas: l.unitPricePesewas, qty: l.quantity, priceRaw: cedis(l.unitPricePesewas),
        })));
      } else {
        setError(r.error);
      }
      setLoaded(true);
    });
  }, [sale.id]);

  useEffect(() => {
    if (query.trim() === '') { setHits([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      const r = await counter.searchProducts(query, sale.channel as 'WALK_IN' | 'WHOLESALE' | 'ROUTE', 8);
      if (!cancelled && r.success) {
        setHits(r.data.products.map((p) => ({
          id: p.id, name: p.name, sku: p.sku, unitPricePesewas: p.unitPricePesewas,
          defaultUnitId: p.defaultUnitId, defaultUnitName: p.defaultUnitName,
        })));
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, sale.channel]);

  function addHit(h: Hit) {
    const unitId = h.defaultUnitId ?? null;
    setRows((cur) => {
      const at = cur.findIndex((r) => r.productId === h.id && r.unitId === unitId);
      if (at >= 0) return cur.map((r, i) => (i === at ? { ...r, qty: r.qty + 1 } : r));
      return [...cur, {
        key: `add-${h.id}-${unitId ?? ''}`, saleLineId: null, productId: h.id, unitId,
        name: h.name, unitName: h.defaultUnitName, origQty: 0, origPricePesewas: h.unitPricePesewas,
        qty: 1, priceRaw: cedis(h.unitPricePesewas),
      }];
    });
    setQuery(''); setHits([]);
  }

  function update(key: string, patch: Partial<CartRow>) {
    setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }
  function setQty(row: CartRow, qty: number) {
    const q = Math.max(0, Math.floor(qty));
    // An added item taken to 0 just leaves the cart; an original one stays, crossed out.
    if (q === 0 && row.saleLineId == null) { setRows((cur) => cur.filter((r) => r.key !== row.key)); return; }
    update(row.key, { qty: q });
  }

  const priceOf = (r: CartRow): number | null => parseCedisToPesewas(r.priceRaw);
  const badPrice = rows.some((r) => r.qty > 0 && priceOf(r) == null);
  const lineTotal = (r: CartRow) => r.qty * (priceOf(r) ?? r.origPricePesewas);
  const newTotalLines = rows.reduce((s, r) => s + lineTotal(r), 0);
  const origTotalLines = rows.reduce((s, r) => s + r.origQty * r.origPricePesewas, 0);
  // Against the lines, so a discount on the original sale carries through.
  const delta = newTotalLines - origTotalLines;
  const newTotal = sale.totalPesewas + delta;

  const changedOriginals = useMemo(() => rows.filter((r) => r.saleLineId != null && (
    r.qty !== r.origQty || (r.qty > 0 && priceOf(r) != null && priceOf(r) !== r.origPricePesewas)
  )), [rows]);
  const added = rows.filter((r) => r.saleLineId == null && r.qty > 0);
  const changed = changedOriginals.length > 0 || added.length > 0;
  const allRemoved = loaded && rows.length > 0 && rows.every((r) => r.qty === 0);
  const reasonOk = !reasonNeeded || (reason.trim().length >= 3 && reason.trim().length <= 200);
  const cashGiven = method === 'CASH' && cashGivenRaw.trim() !== '' ? parseCedisToPesewas(cashGivenRaw) ?? 0 : null;
  const cashShort = delta > 0 && cashGiven != null && cashGiven < delta;
  const needsReference = method.startsWith('MOMO_') || method === 'BANK_TRANSFER';
  const canSave = changed && !allRemoved && !badPrice && reasonOk && !busy && !cashShort;

  async function save() {
    if (!canSave) return;
    setBusy(true); setError(null);
    const r = await counter.editSale({
      originalSaleId: sale.id,
      lineChanges: changedOriginals.map((row) => ({
        saleLineId: row.saleLineId!, quantity: row.qty,
        ...(row.qty > 0 && priceOf(row) !== row.origPricePesewas ? { unitPricePesewas: priceOf(row)! } : {}),
      })),
      addedLines: added.map((row) => ({
        productId: row.productId, quantity: row.qty, unitPricePesewas: priceOf(row)!,
        unitId: row.unitId ?? undefined,
      })),
      extraPayment: delta > 0
        ? { method, reference: needsReference ? reference.trim() || null : null, cashGivenPesewas: cashGiven }
        : null,
      reason: reasonNeeded ? reason.trim() : '',
      allowUnrecordedStock,
    });
    setBusy(false);
    if (!r.success) { setError(r.error); return; }
    const d = r.data;
    const money = d.deltaPesewas > 0
      ? (method === 'CREDIT'
        ? ` Added ${formatMoneyWithCurrency(d.deltaPesewas)} to the account.`
        : ` Collected ${formatMoneyWithCurrency(d.deltaPesewas)} extra by ${methodLabel(method)}.`)
        + (d.changePesewas ? ` Give ${formatMoneyWithCurrency(d.changePesewas)} change.` : '')
      : [
        d.creditReducedPesewas ? ` ${formatMoneyWithCurrency(d.creditReducedPesewas)} off what the customer owes.` : '',
        d.cashBackPesewas ? ` Give the customer ${formatMoneyWithCurrency(d.cashBackPesewas)} back from the drawer.` : '',
      ].join('');
    onDone(`Edited #${sale.id.slice(-6)} → new #${d.newSaleId.slice(-6)}.${money}${d.deltaPesewas < 0 ? ' Put the returned goods back on the shelf.' : ''}${d.printerFailed ? ' Receipt failed — send to counter.' : ''}`);
  }

  function rowState(r: CartRow): 'added' | 'removed' | 'changed' | null {
    if (r.saleLineId == null) return 'added';
    if (r.qty === 0) return 'removed';
    if (r.qty !== r.origQty || (priceOf(r) != null && priceOf(r) !== r.origPricePesewas)) return 'changed';
    return null;
  }

  return (
    <Dialog onClose={onCancel} busy={busy}>
      <DialogContent
        showCloseButton={false}
        className="w-[min(52rem,calc(100%-2rem))] max-h-[92vh] gap-4 overflow-y-auto max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <DialogTitle>Edit sale #{sale.id.slice(-6)}</DialogTitle>
            <p className="text-sm text-text-secondary mt-1">
              Rung by {sale.workerName} · {methodLabel(sale.paymentMethod)}{sale.customerName ? ` · ${sale.customerName}` : ''} · was {formatMoneyWithCurrency(sale.totalPesewas)}
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onCancel} disabled={busy}><XIcon aria-hidden="true" /></Button>
        </div>

        <div className="relative">
          <Input
            autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); addHit(hits[0]); } }}
            inputMode="search" placeholder="Add an item: search by name or SKU"
            aria-label="Add an item" className="h-12 text-base" disabled={busy}
          />
          {hits.length > 0 && (
            <ul className="absolute z-20 left-0 right-0 mt-1 rounded-lg border border-border bg-bg-modal shadow-lg max-h-64 overflow-y-auto">
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" onClick={() => addHit(h)} className="w-full text-left px-3 py-3 border-b border-border-subtle last:border-0 hover:bg-bg-surface flex justify-between gap-2">
                    <span className="min-w-0 truncate">{h.name} <span className="text-text-tertiary text-xs font-mono">{h.sku}</span></span>
                    <span className="font-mono tnum shrink-0">{formatMoney(h.unitPricePesewas)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-border">
          <div className="hidden sm:grid grid-cols-[1fr_9.5rem_7rem_6.5rem_2.5rem] gap-3 px-3 py-2 text-xs uppercase tracking-wider text-text-tertiary border-b border-border">
            <span>Item</span><span className="text-center">Quantity</span><span className="text-right">Price each</span><span className="text-right">Total</span><span />
          </div>
          {!loaded && <div className="px-3 py-6 text-center text-text-tertiary">Loading the sale…</div>}
          {rows.map((r) => {
            const state = rowState(r);
            const removed = state === 'removed';
            return (
              <div key={r.key}
                className={`grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_9.5rem_7rem_6.5rem_2.5rem] items-center gap-x-3 gap-y-2 px-3 py-3 border-b border-border-subtle last:border-0 ${removed ? 'bg-bg-elevated/40' : ''}`}>
                <div className="min-w-0 col-span-2 sm:col-span-1">
                  <div className={`font-medium truncate ${removed ? 'line-through text-text-tertiary' : ''}`}>
                    {r.name}{r.unitName !== 'UNIT' ? ` (${r.unitName})` : ''}
                  </div>
                  <div className="text-xs text-text-tertiary">
                    {state === 'added' && <span className="text-accent">Added</span>}
                    {state === 'removed' && <span>Removed — was {r.origQty} × {formatMoney(r.origPricePesewas)}</span>}
                    {state === 'changed' && <span className="text-accent">Was {r.origQty} × {formatMoney(r.origPricePesewas)}</span>}
                  </div>
                </div>
                {removed ? (
                  <div className="col-span-2 sm:col-span-4 flex justify-end">
                    <Button size="sm" onClick={() => update(r.key, { qty: r.origQty })} disabled={busy}>
                      <Undo2Icon aria-hidden="true" />Put back
                    </Button>
                  </div>
                ) : (<>
                  <div className="flex items-center justify-center gap-1">
                    <Button size="icon" aria-label={`One less ${r.name}`} onClick={() => setQty(r, r.qty - 1)} disabled={busy}>
                      <MinusIcon aria-hidden="true" />
                    </Button>
                    <Input type="number" min={0} inputMode="numeric" value={r.qty}
                      aria-label={`Quantity of ${r.name}`} disabled={busy}
                      onChange={(e) => setQty(r, Number(e.target.value) || 0)}
                      className="h-10 w-14 px-1 text-center font-mono tnum" />
                    <Button size="icon" aria-label={`One more ${r.name}`} onClick={() => setQty(r, r.qty + 1)} disabled={busy}>
                      <PlusIcon aria-hidden="true" />
                    </Button>
                  </div>
                  <Input inputMode="decimal" value={r.priceRaw}
                    aria-label={`Price each of ${r.name}`} disabled={busy}
                    aria-invalid={priceOf(r) == null || undefined}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => update(r.key, { priceRaw: e.target.value })}
                    className="h-10 text-right font-mono tnum" />
                  <span className="text-right font-mono tnum">{formatMoney(lineTotal(r))}</span>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${r.name}`} onClick={() => setQty(r, 0)} disabled={busy}>
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </>)}
              </div>
            );
          })}
        </div>

        {allRemoved && <FeedbackBanner>Every item is removed. Void the sale instead.</FeedbackBanner>}
        {badPrice && <FeedbackBanner>Type a price in cedis, like 12.50.</FeedbackBanner>}

        {reasonNeeded && (
          <Field label="Why is it being edited? (required — the owner sees this)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy}
              placeholder="e.g. customer brought two back, wrong size rung" />
          </Field>
        )}

        {error && <FeedbackBanner>{error}</FeedbackBanner>}

        <div className="sticky bottom-0 bg-bg-modal pt-3 flex flex-col gap-3 border-t border-border">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div><div className="text-text-tertiary">Was</div><div className="font-mono tnum">{formatMoneyWithCurrency(sale.totalPesewas)}</div></div>
            <div><div className="text-text-tertiary">Now</div><div className="font-mono tnum text-base font-semibold">{formatMoneyWithCurrency(newTotal)}</div></div>
            <div>
              <div className="text-text-tertiary">{delta > 0 ? (method === 'CREDIT' ? 'Add to account' : 'Collect') : delta < 0 ? 'Give back' : 'Difference'}</div>
              <div className={`font-mono tnum font-semibold ${delta !== 0 ? 'text-accent' : ''}`}>{formatMoneyWithCurrency(Math.abs(delta))}</div>
            </div>
          </div>

          {delta < 0 && (
            <p className="text-xs text-text-tertiary">
              It comes off what the customer owes first, then as cash from the drawer. Money paid by MoMo or bank can't be given back here.
            </p>
          )}

          {delta > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Extra paid by">
                <NativeSelect value={method} onChange={(e) => setMethod(e.target.value as ExtraMethod)} disabled={busy}>
                  {EXTRA_METHODS
                    .filter((m) => m.value !== 'CREDIT' || sale.customerName)
                    .filter((m) => m.value !== 'BANK_TRANSFER' || offerBank)
                    .map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </NativeSelect>
              </Field>
              {method === 'CASH' && (
                <Field label="Cash received"
                  hint={cashShort
                    ? <span className="text-danger">Less than {formatMoneyWithCurrency(delta)}</span>
                    : cashGiven != null && cashGiven > delta ? `Change ${formatMoneyWithCurrency(cashGiven - delta)}` : undefined}>
                  <Input inputMode="decimal" value={cashGivenRaw} placeholder={formatMoney(delta)}
                    onChange={(e) => setCashGivenRaw(e.target.value)} className="font-mono tnum text-right" />
                </Field>
              )}
              {needsReference && (
                <Field label="Reference">
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transaction ID" />
                </Field>
              )}
            </div>
          )}

          {added.length > 0 || changedOriginals.some((r) => r.qty > r.origQty) ? (
            <label className="flex items-start gap-3 text-sm">
              <Checkbox className="mt-0.5" checked={allowUnrecordedStock} disabled={busy}
                onCheckedChange={(checked) => setAllowUnrecordedStock(checked === true)} />
              <span>Restock not recorded yet
                <small className="block text-xs text-text-secondary">The goods are here; the delivery will be entered later.</small>
              </span>
            </label>
          ) : null}

          <div className="flex gap-3">
            <Button size="lg" onClick={onCancel} disabled={busy}>Cancel</Button>
            <Button size="lg" variant="primary" onClick={() => void save()} disabled={!canSave} className="flex-1">
              {busy ? 'Saving…'
                : !changed ? 'Nothing changed yet'
                : delta > 0 ? (method === 'CREDIT' ? `Save & add ${formatMoneyWithCurrency(delta)} to account` : `Save & collect ${formatMoneyWithCurrency(delta)}`)
                : delta < 0 ? `Save & give back ${formatMoneyWithCurrency(-delta)}`
                : 'Save changes'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
