// Editing a rung sale (editSale in src/main/services/correctSale.ts).
//
// Edit opens the sale on the sale screen, like Duplicate: its items load into
// the cart, where they are changed the way any cart is. `editChanges` works out
// what changed against the sale as rung, and `EditSaleSaveDialog` is what F2 /
// Save changes opens: was / now / difference, how an increase is paid, the
// reason, then Save.
//
// Saving voids the original and rings the edited sale in its place. When the
// total goes down, the server takes it off what's owed on account first, then
// gives cash back from the sale's drawer; MoMo and bank aren't refunded here.
// When it goes up, the extra is collected here.
//
// Owners and founders save without a reason. Supervisors and cashiers say why:
// their edit goes on the owner's list. A cashier changes quantities only (the
// cart store refuses new items; prices can't be typed by a cashier anyway).

import { XIcon } from 'lucide-react';
import { useState } from 'react';
import { counter } from '../lib/ipc';
import { useBankInUse } from '../store/paymentSettings';
import { useSession } from '../store/session';
import type { CartLine, EditingSale } from '../store/cart';
import { formatMoney, formatMoneyWithCurrency, parseCedisToPesewas } from '../../shared/lib/money';
import { FeedbackBanner } from './FeedbackBanner';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { Checkbox } from './ui/checkbox';

type ExtraMethod = 'CASH' | 'MOMO_MTN' | 'MOMO_VODAFONE' | 'MOMO_AIRTELTIGO' | 'BANK_TRANSFER' | 'CREDIT';
const EXTRA_METHODS: Array<{ value: ExtraMethod; label: string }> = [
  { value: 'CASH', label: 'Cash' },
  { value: 'MOMO_MTN', label: 'MTN MoMo' },
  { value: 'MOMO_VODAFONE', label: 'Telecel Cash' },
  { value: 'MOMO_AIRTELTIGO', label: 'AirtelTigo Money' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CREDIT', label: 'Pay later (on account)' },
];
export const editMethodLabel = (m: string) => EXTRA_METHODS.find((x) => x.value === m)?.label ?? m;

export interface EditChanges {
  lineChanges: Array<{ saleLineId: string; quantity: number; unitPricePesewas?: number }>;
  addedLines: Array<{ productId: string; quantity: number; unitPricePesewas: number; unitId?: string }>;
  /** Original lines no longer in the cart, to show with Put back. */
  removed: CartLine[];
  /** New total minus the old one (lines only, so a discount carries over). */
  deltaPesewas: number;
  newTotalPesewas: number;
  changed: boolean;
  /** More pieces of some product than the sale had, whatever the unit: may need stock. */
  takesMoreStock: boolean;
}

/** What the cart changes about the sale being edited. */
export function editChanges(editing: EditingSale, lines: CartLine[]): EditChanges {
  const lineChanges: EditChanges['lineChanges'] = [];
  const removed: CartLine[] = [];
  for (const orig of editing.originalLines) {
    const now = lines.find((l) => l.saleLineId === orig.saleLineId);
    if (!now) {
      removed.push(orig);
      lineChanges.push({ saleLineId: orig.saleLineId!, quantity: 0 });
      continue;
    }
    const priceChanged = now.unitPricePesewas !== orig.unitPricePesewas;
    if (now.quantity !== orig.quantity || priceChanged) {
      lineChanges.push({
        saleLineId: orig.saleLineId!, quantity: now.quantity,
        ...(priceChanged ? { unitPricePesewas: now.unitPricePesewas } : {}),
      });
    }
  }
  const addedLines = lines.filter((l) => !l.saleLineId && l.quantity > 0).map((l) => ({
    productId: l.productId, quantity: l.quantity, unitPricePesewas: l.unitPricePesewas,
    unitId: l.unitId ?? undefined,
  }));
  const pieces = (ls: CartLine[], productId: string) =>
    ls.reduce((n, l) => (l.productId === productId ? n + l.quantity * l.factor : n), 0);
  const takesMoreStock = lines.some((l) => pieces(lines, l.productId) > pieces(editing.originalLines, l.productId));
  const sum = (ls: CartLine[]) => ls.reduce((s, l) => s + l.quantity * l.unitPricePesewas, 0);
  const deltaPesewas = sum(lines) - sum(editing.originalLines);
  return {
    lineChanges, addedLines, removed, deltaPesewas,
    newTotalPesewas: editing.totalPesewas + deltaPesewas,
    changed: lineChanges.length > 0 || addedLines.length > 0,
    takesMoreStock,
  };
}

export function EditSaleSaveDialog({ editing, lines, onCancel, onDone }: {
  editing: EditingSale;
  lines: CartLine[];
  onCancel: () => void;
  /** Saved: the message for the cashier, whether the receipt failed to print,
   *  and the new sale to print when printing is manual (else null). */
  onDone: (msg: string, printerFailed: boolean, unprintedSaleId: string | null) => void;
}) {
  const role = useSession((s) => s.workerRole);
  const reasonNeeded = role !== 'OWNER' && role !== 'FOUNDER';
  const c = editChanges(editing, lines);
  const delta = c.deltaPesewas;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<ExtraMethod>(() => {
    const m = EXTRA_METHODS.find((x) => x.value === editing.paymentMethod)?.value ?? 'CASH';
    return m === 'CREDIT' && !editing.customerName ? 'CASH' : m;
  });
  const [cashGivenRaw, setCashGivenRaw] = useState('');
  const [reference, setReference] = useState('');
  const [allowUnrecordedStock, setAllowUnrecordedStock] = useState(false);
  const [stockRefused, setStockRefused] = useState(false);
  const offerBank = useBankInUse() || editing.paymentMethod === 'BANK_TRANSFER';

  const allRemoved = lines.length === 0;
  const reasonOk = !reasonNeeded || (reason.trim().length >= 3 && reason.trim().length <= 200);
  const cashGiven = method === 'CASH' && cashGivenRaw.trim() !== '' ? parseCedisToPesewas(cashGivenRaw) ?? 0 : null;
  const cashShort = delta > 0 && cashGiven != null && cashGiven < delta;
  const needsReference = method.startsWith('MOMO_') || method === 'BANK_TRANSFER';
  const canSave = c.changed && !allRemoved && reasonOk && !busy && !cashShort;

  async function save() {
    if (!canSave) return;
    setBusy(true); setError(null);
    const r = await counter.editSale({
      originalSaleId: editing.saleId,
      lineChanges: c.lineChanges,
      addedLines: c.addedLines,
      extraPayment: delta > 0
        ? { method, reference: needsReference ? reference.trim() || null : null, cashGivenPesewas: cashGiven }
        : null,
      reason: reasonNeeded ? reason.trim() : '',
      allowUnrecordedStock,
    });
    setBusy(false);
    if (!r.success) {
      setError(r.error);
      // Stock can have moved since the sale was opened: offer the box the message names.
      if (r.error.includes('Restock not recorded yet')) setStockRefused(true);
      return;
    }
    const d = r.data;
    const money = d.deltaPesewas > 0
      ? (method === 'CREDIT'
        ? ` Added ${formatMoneyWithCurrency(d.deltaPesewas)} to the account.`
        : ` Collected ${formatMoneyWithCurrency(d.deltaPesewas)} extra by ${editMethodLabel(method)}.`)
        + (d.changePesewas ? ` Give ${formatMoneyWithCurrency(d.changePesewas)} change.` : '')
      : [
        d.creditReducedPesewas ? ` ${formatMoneyWithCurrency(d.creditReducedPesewas)} off what the customer owes.` : '',
        d.cashBackPesewas ? ` Give the customer ${formatMoneyWithCurrency(d.cashBackPesewas)} back from the drawer.` : '',
      ].join('');
    onDone(
      `Edited #${editing.saleId.slice(-6)} → new #${d.newSaleId.slice(-6)}.${money}`
        + `${d.deltaPesewas < 0 ? ' Put the returned goods back on the shelf.' : ''}`
        + `${d.printerFailed ? ' Receipt failed — send to counter.' : ''}`,
      d.printerFailed,
      d.printSkipped ? d.newSaleId : null,
    );
  }

  return (
    <Dialog onClose={onCancel} busy={busy}>
      <DialogContent showCloseButton={false} className="w-[min(36rem,calc(100%-2rem))] gap-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <DialogTitle>Save changes to sale #{editing.saleId.slice(-6)}</DialogTitle>
            <p className="text-sm text-text-secondary mt-1">
              Rung by {editing.workerName} · {editMethodLabel(editing.paymentMethod)}
              {editing.customerName ? ` · ${editing.customerName}` : ''}
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onCancel} disabled={busy}><XIcon aria-hidden="true" /></Button>
        </div>

        <div className="grid grid-cols-3 gap-3 text-sm">
          <div><div className="text-text-tertiary">Was</div><div className="font-mono tnum">{formatMoneyWithCurrency(editing.totalPesewas)}</div></div>
          <div><div className="text-text-tertiary">Now</div><div className="font-mono tnum text-base font-semibold">{formatMoneyWithCurrency(c.newTotalPesewas)}</div></div>
          <div>
            <div className="text-text-tertiary">{delta > 0 ? (method === 'CREDIT' ? 'Add to account' : 'Collect') : delta < 0 ? 'Give back' : 'Difference'}</div>
            <div className={`font-mono tnum font-semibold ${delta !== 0 ? 'text-accent' : ''}`}>{formatMoneyWithCurrency(Math.abs(delta))}</div>
          </div>
        </div>

        {allRemoved && <FeedbackBanner>Every item is removed. Void the sale instead.</FeedbackBanner>}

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
                  .filter((m) => m.value !== 'CREDIT' || editing.customerName)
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

        {reasonNeeded && (
          <Field label="Why is it being edited? (required — the owner sees this)"
            hint={reasonOk ? undefined
              : reason.trim().length > 200 ? 'Shorten the reason to 200 letters to save.'
              : 'Type a reason to save, at least 3 letters.'}>
            <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy}
              placeholder="e.g. customer brought two back, wrong size rung"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
          </Field>
        )}

        {(c.takesMoreStock || stockRefused) && (
          <label className="flex items-start gap-3 text-sm">
            <Checkbox className="mt-0.5" checked={allowUnrecordedStock} disabled={busy}
              onCheckedChange={(checked) => setAllowUnrecordedStock(checked === true)} />
            <span>Restock not recorded yet
              <small className="block text-xs text-text-secondary">The goods are here; the delivery will be entered later.</small>
            </span>
          </label>
        )}

        {error && <FeedbackBanner>{error}</FeedbackBanner>}

        <div className="flex gap-3">
          <Button size="lg" onClick={onCancel} disabled={busy}>Back to the sale</Button>
          <Button size="lg" variant="primary" onClick={() => void save()} disabled={!canSave} className="flex-1"
            autoFocus={!reasonNeeded}>
            {busy ? 'Saving…'
              : !c.changed ? 'Nothing changed yet'
              : delta > 0 ? (method === 'CREDIT' ? `Save & add ${formatMoneyWithCurrency(delta)} to account` : `Save & collect ${formatMoneyWithCurrency(delta)}`)
              : delta < 0 ? `Save & give back ${formatMoneyWithCurrency(-delta)}`
              : 'Save changes'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
