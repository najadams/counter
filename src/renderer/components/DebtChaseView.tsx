// Customers page → To chase: everyone who owes, one row per customer, in the
// order they should be chased today (debtCollection.ts listDebtChaseList).
// Remind by WhatsApp/SMS, log a call, or take a payment from the row.

import { useEffect, useState } from 'react';
import { counter } from '../lib/ipc';
import { formatMoney, formatMoneyWithCurrency } from '../../shared/lib/money';
import type { DebtChaseList, DebtChaseReason, DebtChaseRow, DebtCollectionGetResponse, DebtFollowupOutcome } from '../../shared/types/ipc';
import { Badge, type BadgeTone } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { DebtFollowUpForm } from './DebtFollowUpForm';
import { DebtReminderDialog } from './DebtReminderDialog';
import { FeedbackBanner } from './FeedbackBanner';

type Filter = 'today' | 'overdue' | 'promised' | 'all';

const FILTERS: Array<{ value: Filter; label: string; count: (c: DebtChaseList['counts']) => number; empty: string }> = [
  { value: 'today', label: 'To chase today', count: (c) => c.chaseToday, empty: 'Nobody to chase today.' },
  { value: 'overdue', label: 'All overdue', count: (c) => c.overdue, empty: 'Nobody is overdue.' },
  { value: 'promised', label: 'Promised to pay', count: (c) => c.promised, empty: 'No open promises.' },
  { value: 'all', label: 'Everyone who owes', count: (c) => c.owing, empty: 'Nobody owes the shop.' },
];

export const CHASE_LABEL: Record<DebtChaseReason, string> = {
  PROMISE_DUE: 'Promised today', FOLLOW_UP_DUE: 'Follow-up due', OVERDUE: 'Overdue',
  WAITING: 'Waiting', NOT_DUE: 'Not due yet',
};
const CHASE_TONE: Record<DebtChaseReason, BadgeTone> = {
  PROMISE_DUE: 'accent', FOLLOW_UP_DUE: 'warning', OVERDUE: 'danger', WAITING: 'neutral', NOT_DUE: 'neutral',
};
const OUTCOME_LABEL: Record<DebtFollowupOutcome, string> = {
  NO_ANSWER: 'no answer', PROMISED_TO_PAY: 'promised to pay', PART_PAID: 'part paid', DISPUTED: 'disputed',
  REFUSED: 'refused', REMINDER_SENT: 'reminder sent', OTHER: 'note',
};

function shortDate(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00.000Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function daysAgo(iso: string): string {
  const today = new Date().toISOString().slice(0, 10);
  const d = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}

/** Why the row is waiting, in words: "promised 19 Dec", "follow up 19 Dec", "contacted today". */
function waitingDetail(r: DebtChaseRow): string | null {
  const today = new Date().toISOString().slice(0, 10);
  if (r.reason === 'PROMISE_DUE' && r.openPromise) return `${formatMoney(r.openPromise.promisedAmountPesewas)} promised for today`;
  if (r.reason === 'FOLLOW_UP_DUE' && r.nextFollowUpAt) return r.nextFollowUpAt < today ? `since ${shortDate(r.nextFollowUpAt)}` : 'today';
  if (r.reason !== 'WAITING') return null;
  if (r.lastFollowUpAt?.slice(0, 10) === today) return 'contacted today';
  if (r.openPromise) return `promised ${shortDate(r.openPromise.promiseDueDate)}`;
  if (r.nextFollowUpAt) return `follow up ${shortDate(r.nextFollowUpAt)}`;
  return null;
}

export function DebtChaseView({
  onOpenCustomer, onTakePayment, refreshKey = 0,
}: {
  onOpenCustomer: (customerId: string) => void;
  onTakePayment: (c: { customerId: string; displayName: string }) => void;
  /** Bump to reload, e.g. after a payment taken from this view. */
  refreshKey?: number;
}) {
  const [data, setData] = useState<DebtChaseList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('today');
  const [search, setSearch] = useState('');
  const [remind, setRemind] = useState<string | null>(null);
  const [logCall, setLogCall] = useState<DebtChaseRow | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // A payment taken from the parent reloads the list; an earlier message no longer applies.
  useEffect(() => { if (refreshKey) setInfo(null); }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    void counter.debtChaseList().then((r) => {
      if (cancelled) return;
      if (r.success) { setData(r.data); setError(null); } else setError(r.error);
    });
    return () => { cancelled = true; };
  }, [refreshKey, tick]);

  function done(message: string) {
    setRemind(null);
    setLogCall(null);
    setInfo(message);
    setTick((t) => t + 1);
  }

  if (error) return <div className="panel border-danger p-4 text-danger text-sm">{error}</div>;
  if (!data) return <div className="text-text-tertiary text-sm">Loading…</div>;

  const q = search.trim().toLowerCase();
  const visible = data.rows.filter((r) =>
    (filter === 'all'
      || (filter === 'today' && r.chaseToday)
      || (filter === 'overdue' && r.oldestDaysOverdue !== null)
      || (filter === 'promised' && r.openPromise !== null))
    && (!q || r.customerName.toLowerCase().includes(q)
      || (r.businessName?.toLowerCase().includes(q) ?? false) || r.phone.includes(q)));
  const current = FILTERS.find((f) => f.value === filter)!;

  return (
    <div className="flex flex-col gap-5">
      {info && <FeedbackBanner tone="success">{info}</FeedbackBanner>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" role="group" aria-label="Who to show">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}
            className={`panel p-4 text-left hover:border-accent hover:bg-accent/5 ${filter === f.value ? 'border-accent' : 'border-border'}`}>
            <div className="text-text-secondary uppercase tracking-wider text-xs">{f.label}</div>
            <div className="font-mono tnum text-xl mt-1">{f.count(data.counts)}</div>
            {f.value === 'today' && data.counts.chaseToday > 0 && (
              <div className="text-text-tertiary text-xs mt-1 font-mono tnum">{formatMoneyWithCurrency(data.counts.chaseTodayPesewas)}</div>
            )}
          </button>
        ))}
      </div>

      <Input value={search} onChange={(e) => setSearch(e.target.value)}
        placeholder="Filter by customer, company, or phone…" aria-label="Filter customers" />

      <div className="panel overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead className="text-right">Owes</TableHead>
              <TableHead>Last contact</TableHead>
              <TableHead>Now</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((r) => {
              const detail = waitingDetail(r);
              return (
                <TableRow key={r.customerId} className="cursor-pointer" onClick={() => onOpenCustomer(r.customerId)}
                  title="Open this customer's collection page">
                  <TableCell className="px-4 py-3">
                    <button onClick={(e) => { e.stopPropagation(); onOpenCustomer(r.customerId); }}
                      className="text-left text-accent hover:underline font-medium">{r.customerName}</button>
                    <div className="text-text-tertiary text-xs">{r.businessName ? `${r.businessName} · ` : ''}{r.phone}</div>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <div className="font-mono tnum">{formatMoney(r.owedPesewas)}</div>
                    <div className={`text-xs ${r.oldestDaysOverdue == null ? 'text-text-tertiary' : r.oldestDaysOverdue > 60 ? 'text-danger' : 'text-warning'}`}>
                      {r.oldestDaysOverdue == null ? 'not yet due'
                        : `${r.oldestDaysOverdue === 1 ? '1 day' : `${r.oldestDaysOverdue} days`} overdue`}
                      {r.overduePesewas > 0 && r.overduePesewas < r.owedPesewas && <> · {formatMoney(r.overduePesewas)}</>}
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-sm">
                    {r.lastFollowUpAt
                      ? <>{daysAgo(r.lastFollowUpAt)}<div className="text-text-tertiary text-xs">{r.lastFollowUpOutcome ? OUTCOME_LABEL[r.lastFollowUpOutcome] : ''}</div></>
                      : <span className="text-text-tertiary">never</span>}
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge tone={CHASE_TONE[r.reason]}>{CHASE_LABEL[r.reason]}</Badge>
                    {detail && <div className="text-text-tertiary text-xs mt-1">{detail}</div>}
                  </TableCell>
                  <TableCell className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setRemind(r.customerId)}>Remind</Button>
                      <Button size="sm" variant="ghost" onClick={() => setLogCall(r)}>Log a call</Button>
                      <Button size="sm" variant="primary"
                        onClick={() => onTakePayment({ customerId: r.customerId, displayName: r.customerName })}>
                        Take payment
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {visible.length === 0 && (
              <TableRow><TableCell colSpan={5} className="px-4 py-6 text-text-tertiary text-center">
                {q ? 'No customers match.' : current.empty}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-text-tertiary text-xs">
        A customer leaves today&apos;s list once they are contacted, promise a date, or pay. A promise not kept by its date
        is marked broken and they come back. Paying the promised amount marks it kept.
      </p>

      {remind && <DebtReminderDialog customerId={remind} onClose={() => setRemind(null)} onSent={done} />}
      {logCall && <LogCallDialog row={logCall} onClose={() => setLogCall(null)} onDone={done} />}
    </div>
  );
}

function LogCallDialog({ row, onClose, onDone }: { row: DebtChaseRow; onClose: () => void; onDone: (m: string) => void }) {
  const [debt, setDebt] = useState<DebtCollectionGetResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void counter.debtCollectionGet(row.customerId).then((r) => { if (r.success) setDebt(r.data); else setError(r.error); });
  }, [row.customerId]);
  return (
    <Dialog onClose={onClose}>
      <DialogContent className="w-[min(30rem,calc(100%-2rem))] gap-4 p-6">
        <DialogHeader><DialogTitle>Log a call: {row.customerName}</DialogTitle></DialogHeader>
        {error && <div role="alert" className="text-danger text-sm">{error}</div>}
        {debt && (
          <DebtFollowUpForm sales={debt.openSales} defaultMethod="CALL" defaultOutcome="NO_ANSWER"
            onSubmit={async (payload) => {
              const r = await counter.debtFollowupRecord({ customerId: row.customerId, ...payload });
              if (!r.success) { setError(r.error); return; }
              onDone(payload.outcome === 'PROMISED_TO_PAY' ? 'Call and promise recorded.' : 'Call recorded.');
            }} />
        )}
      </DialogContent>
    </Dialog>
  );
}
