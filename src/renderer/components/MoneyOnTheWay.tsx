// MoneyOnTheWay — cash that left the shop for the bank and hasn't been
// confirmed there. Shown to supervisors and owners on Money out and to owners
// under Reports → Money. Someone other than the sender settles it: it reached
// the bank (with the slip number), or it came back. No balances here.

import { useCallback, useEffect, useState } from 'react';
import { counter } from '../lib/ipc';
import { formatDateTime } from '../lib/dates';
import { useSession } from '../store/session';
import { formatMoneyWithCurrency, parseCedisToPesewas } from '../../shared/lib/money';
import type { MoneyMovePlace, MoneyMoveRow } from '../../shared/types/ipc';
import { FeedbackBanner } from './FeedbackBanner';
import { SupervisorPinModal } from './SupervisorPinModal';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { Segmented } from './ui/segmented';

export function MoneyOnTheWay({ shiftId = null, reload = 0, onChanged }: {
  /** The open shift whose till the cash may come back to. */
  shiftId?: string | null;
  /** Change it to fetch the list again. */
  reload?: number;
  onChanged?: () => void;
}) {
  const [moves, setMoves] = useState<MoneyMoveRow[]>([]);
  const [settling, setSettling] = useState<MoneyMoveRow | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await counter.moneyOnTheWay();
    if (r.success) setMoves(r.data.moves);
    setError(r.success ? null : r.error);
  }, []);
  useEffect(() => { void refresh(); }, [refresh, reload]);

  if (moves.length === 0 && !info && !error) return null;
  return (
    <section aria-label="Money on the way to the bank" className="panel p-4 flex flex-col gap-3 print:hidden">
      <div>
        <h2 className="text-base font-semibold text-text-primary">Money on the way to the bank</h2>
        {moves.length > 0 && <p className="text-text-tertiary text-sm mt-1">It has left the shop, but nobody has confirmed it reached the bank.</p>}
      </div>
      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {info && <div role="status" className="rounded-lg border border-success/40 bg-success/10 text-success px-3 py-2 text-sm">{info}</div>}
      <ul className="divide-y divide-border-subtle">
        {moves.map((move) => (
          <li key={move.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-medium">
                <span className="font-mono tnum">{formatMoneyWithCurrency(move.amountPesewas)}</span> to {move.toName}
              </div>
              <div className="text-text-tertiary text-sm">
                {move.carriedBy} took it from {move.fromName}, {formatDateTime(move.occurredAt)}. Approved by {move.movedByName}.
              </div>
            </div>
            <Button onClick={() => { setInfo(null); setSettling(move); }}>Confirm deposit</Button>
          </li>
        ))}
      </ul>
      {settling && (
        <SettleDialog move={settling} shiftId={shiftId} onClose={() => setSettling(null)}
          onDone={(message) => { setSettling(null); setInfo(message); void refresh(); onChanged?.(); }} />
      )}
    </section>
  );
}

function SettleDialog({ move, shiftId, onClose, onDone }: {
  move: MoneyMoveRow; shiftId: string | null; onClose: () => void; onDone: (message: string) => void;
}) {
  const role = useSession((s) => s.workerRole);
  const isOwner = role === 'OWNER' || role === 'FOUNDER';
  const [outcome, setOutcome] = useState<'DEPOSITED' | 'RETURNED'>('DEPOSITED');
  const [amount, setAmount] = useState((move.amountPesewas / 100).toFixed(2));
  const [slip, setSlip] = useState('');
  const [notes, setNotes] = useState('');
  const [places, setPlaces] = useState<MoneyMovePlace[]>([]);
  const [placeId, setPlaceId] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void counter.moneyMovePlaces(shiftId).then((r) => {
      if (!r.success) { setError(r.error); return; }
      const found = [...r.data.safes, ...(isOwner && r.data.till ? [r.data.till] : [])];
      setPlaces(found);
      setPlaceId(found[0]?.id ?? '');
    });
  }, [shiftId, isOwner]);

  const deposited = outcome === 'DEPOSITED';
  const arrived = parseCedisToPesewas(amount);
  const missing = arrived == null ? 0 : move.amountPesewas - arrived;
  const ready = deposited
    ? arrived != null && arrived > 0 && missing >= 0 && slip.trim() !== '' && (missing === 0 || notes.trim() !== '')
    : placeId !== '';

  async function approve(supervisorWorkerId: string, supervisorPin: string) {
    const r = await counter.settleMoneyMove({
      transferId: move.id, outcome, supervisorWorkerId, supervisorPin,
      arrivedPesewas: deposited ? arrived! : undefined,
      returnedToFinancialAccountId: deposited ? undefined : placeId,
      reference: slip.trim() || null, notes: notes.trim() || null,
    });
    setAsking(false);
    if (!r.success) { setError(r.error); return; }
    onDone(deposited
      ? `${formatMoneyWithCurrency(arrived!)} is now in ${move.toName}.`
      : `${formatMoneyWithCurrency(move.amountPesewas)} is back in ${places.find((p) => p.id === placeId)?.name}.`);
  }

  return (
    <Dialog onClose={onClose}>
      <DialogContent className="w-[min(30rem,calc(100%-2rem))]">
        <DialogHeader>
          <DialogTitle>{formatMoneyWithCurrency(move.amountPesewas)} to {move.toName}</DialogTitle>
          <DialogDescription>{move.carriedBy} took it on {formatDateTime(move.occurredAt)}.</DialogDescription>
        </DialogHeader>
        <Segmented label="What happened to the money" value={outcome} onChange={(next) => { setOutcome(next); setError(null); }}
          options={[{ value: 'DEPOSITED', label: 'It reached the bank' }, { value: 'RETURNED', label: 'It came back' }]} />
        {deposited ? (
          <>
            <Field label="Amount on the deposit slip (GHS)">
              <Input className="font-mono tnum text-right" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label="Deposit slip number">
              <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
            </Field>
            {missing < 0 && <p className="text-danger text-sm">That is more than was sent.</p>}
            {missing > 0 && (
              <p className="text-warning text-sm">
                {formatMoneyWithCurrency(missing)} is missing. An owner has to confirm this, and it is recorded as a loss.
              </p>
            )}
          </>
        ) : (
          <Field label="Where is the cash now?">
            <NativeSelect value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
              {places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          </Field>
        )}
        <Field label={missing > 0 && deposited ? 'What happened to the missing money?' : 'Notes (optional)'}>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {error && <FeedbackBanner>{error}</FeedbackBanner>}
        <div className="flex gap-3">
          <Button size="lg" onClick={onClose}>Cancel</Button>
          <Button size="lg" variant="primary" disabled={!ready} onClick={() => { setError(null); setAsking(true); }}>
            {deposited ? 'Confirm deposit' : 'Record it back'}
          </Button>
        </div>
        {asking && (
          <SupervisorPinModal onCancel={() => setAsking(false)} onApprove={(id, pin) => void approve(id, pin)}
            title="Approve with your PIN. It can't be the person who sent the money, unless they own the shop." />
        )}
      </DialogContent>
    </Dialog>
  );
}
