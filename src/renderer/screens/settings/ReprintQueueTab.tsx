// ReprintQueueTab — list of sales whose receipt failed to print.
// Retry calls into the printer adapter; on success the row is resolved.
// Discard is supervisor-allowed when the receipt is no longer needed.

import { useEffect, useState } from 'react';
import { counter } from '../../lib/ipc';
import { useSession } from '../../store/session';
import { formatMoneyWithCurrency } from '../../../shared/lib/money';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { formatDateTime } from '../../lib/dates';

interface Reprint {
  id: string; saleId: string; reason: string;
  saleTotalPesewas: number; saleCreatedAt: string;
  saleWorkerName: string; ageHours: number; createdAt: string;
}

export function ReprintQueueTab() {
  const myRole = useSession((s) => s.workerRole);
  const isQueueRole = myRole === 'SUPERVISOR' || myRole === 'OWNER' || myRole === 'FOUNDER';

  const [reprints, setReprints] = useState<Reprint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<Reprint | null>(null);

  async function refresh() {
    if (!isQueueRole) return;
    setLoading(true); setError(null);
    const r = await counter.listPendingReprints();
    setLoading(false);
    if (!r.success) { setError(r.error); return; }
    setReprints(r.data.reprints);
  }

  useEffect(() => { void refresh(); /* eslint-disable-next-line */ }, []);

  function flash(msg: string, kind: 'info' | 'error') {
    if (kind === 'info') { setInfo(msg); setError(null); setTimeout(() => setInfo(null), 4000); }
    else { setError(msg); setInfo(null); }
  }

  async function retry(r: Reprint) {
    setError(null);
    const res = await counter.retryReprint({ reprintId: r.id });
    if (!res.success) return flash(res.error, 'error');
    if (res.data.printed) {
      flash(`Reprinted sale ${r.saleId.slice(-6)}.`, 'info');
      await refresh();
    } else {
      flash(`Print failed: ${res.data.error ?? 'unknown'}`, 'error');
    }
  }

  if (!isQueueRole) {
    return (
      <div className="bg-bg-elevated border border-border-subtle p-6 rounded text-text-tertiary">
        Reprint queue is for supervisors, owners and founders only.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div className="text-text-secondary text-sm">
          {reprints.length} pending {reprints.length === 1 ? 'receipt' : 'receipts'}
        </div>
        <Button onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>

      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {info && <div className="bg-success/10 border border-success/40 text-success text-sm px-3 py-2 rounded">{info}</div>}

      <div className="bg-bg-elevated rounded border border-border-subtle overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-3">Sale</TableHead>
              <TableHead className="px-3">Cashier</TableHead>
              <TableHead className="text-right px-3">Total</TableHead>
              <TableHead className="px-3">Reason</TableHead>
              <TableHead className="px-3">Age</TableHead>
              <TableHead className="px-3"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && (
              <TableRow><TableCell colSpan={6} className="px-4 py-6 text-center text-text-tertiary">Loading…</TableCell></TableRow>
            )}
            {!loading && reprints.length === 0 && (
              <TableRow><TableCell colSpan={6} className="px-4 py-6 text-center text-text-tertiary">
                Queue is empty. All receipts printed cleanly.
              </TableCell></TableRow>
            )}
            {reprints.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="px-3 py-2 font-mono text-xs">
                  {r.saleId.slice(-8)}
                  <div className="text-text-tertiary">{formatDateTime(r.saleCreatedAt)}</div>
                </TableCell>
                <TableCell className="px-3 py-2">{r.saleWorkerName}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{formatMoneyWithCurrency(r.saleTotalPesewas)}</TableCell>
                <TableCell className="px-3 py-2 text-text-secondary">{r.reason}</TableCell>
                <TableCell className="px-3 py-2 text-text-tertiary">{formatAge(r.ageHours)}</TableCell>
                <TableCell className="px-3 py-2 text-right">
                  <div className="flex gap-2 justify-end">
                    <Button variant="primary" size="sm" onClick={() => void retry(r)}>
                      Print now
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => setDiscarding(r)}>
                      Discard
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {discarding && (
        <DiscardModal
          reprint={discarding}
          onCancel={() => setDiscarding(null)}
          onDone={async (msg) => { setDiscarding(null); flash(msg, 'info'); await refresh(); }}
        />
      )}
    </div>
  );
}

function DiscardModal({ reprint, onCancel, onDone }: {
  reprint: Reprint; onCancel: () => void; onDone: (msg: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (!reason.trim()) return setErr('Reason required.');
    setBusy(true);
    const r = await counter.discardReprint({ reprintId: reprint.id, reason: reason.trim() });
    setBusy(false);
    if (!r.success) return setErr(r.error);
    onDone('Receipt discarded.');
  }

  return (
    <Dialog onClose={onCancel} busy={busy}>
      <DialogContent showCloseButton={false} className="w-[min(28rem,calc(100%-2rem))] gap-4">
        <DialogHeader>
          <DialogTitle>Discard pending receipt</DialogTitle>
          <DialogDescription>
            Sale <span className="font-mono">{reprint.saleId.slice(-8)}</span> · <span className="font-mono tnum">{formatMoneyWithCurrency(reprint.saleTotalPesewas)}</span> · {reprint.saleWorkerName}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-text-tertiary">
          Discarding removes this from the queue without printing. The sale itself is unaffected. Use this when the customer has already left and the receipt is no longer needed.
        </p>
        <Field label="Reason">
          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="customer left, paper out for hours, etc." />
        </Field>
        {err && <FeedbackBanner>{err}</FeedbackBanner>}
        <DialogFooter>
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Discarding…' : 'Discard'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatAge(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}
