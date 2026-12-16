// Customers page → Activity: who is buying, who is slowing down, who has gone
// quiet. Judged per customer against their own rhythm (customerActivity.ts).
// Deliberately only here and on the customer's page, never on Home.

import { useEffect, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { counter } from '../lib/ipc';
import { formatMoney } from '../../shared/lib/money';
import type { ActivityStatus, CustomerActivityList, CustomerActivityRow } from '../../shared/types/ipc';
import { Badge, type BadgeTone } from './ui/badge';
import { Input } from './ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

export const ACTIVITY_LABEL: Record<ActivityStatus, string> = {
  ACTIVE: 'Active', SLOWING: 'Slowing', GONE_QUIET: 'Gone quiet', LOST: 'Lost',
  NEW: 'New', NEVER: 'Never bought',
};

export const ACTIVITY_TONE: Record<ActivityStatus, BadgeTone> = {
  ACTIVE: 'success', SLOWING: 'warning', GONE_QUIET: 'warning', LOST: 'danger',
  NEW: 'accent', NEVER: 'neutral',
};

const ACTIVITY_HINT: Record<ActivityStatus, string> = {
  ACTIVE: 'Buying as often as usual.',
  SLOWING: 'Still coming, but spent less than half in the last 30 days.',
  GONE_QUIET: 'Has not bought for longer than usual.',
  LOST: 'Has not bought for a long time (90 days or 4 times their usual gap).',
  NEW: 'First bought within the last 30 days.',
  NEVER: 'On the list but never bought.',
};

const FILTERS: ActivityStatus[] = ['GONE_QUIET', 'SLOWING', 'LOST', 'ACTIVE', 'NEW', 'NEVER'];

const TYPE_LABEL: Record<string, string> = {
  WALK_IN_REGULAR: 'Regular walk-in', WHOLESALE: 'Wholesale', ROUTE: 'Route', STAFF_FAMILY: 'Staff / family',
};

export function daysAgoLabel(days: number | null): string {
  if (days == null) return '—';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

export function gapLabel(days: number | null): string {
  if (days == null) return '—';
  return days === 1 ? 'every day' : `every ${days} days`;
}

export function CustomerActivityView({ onOpenCustomer }: { onOpenCustomer: (customerId: string) => void }) {
  const [data, setData] = useState<CustomerActivityList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<ActivityStatus | 'ALL'>('GONE_QUIET');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let cancelled = false;
    void counter.customerActivityList().then((r) => {
      if (cancelled) return;
      if (r.success) { setData(r.data); setError(null); } else setError(r.error);
    });
    return () => { cancelled = true; };
  }, []);

  if (error) return <div className="panel border-danger p-4 text-danger text-sm">{error}</div>;
  if (!data) return <div className="text-text-tertiary text-sm">Loading…</div>;

  const q = filter.trim().toLowerCase();
  const visible = data.rows.filter((r) =>
    (status === 'ALL' || r.status === status)
    && (!q || r.displayName.toLowerCase().includes(q)
      || (r.businessName?.toLowerCase().includes(q) ?? false)
      || r.phone.includes(q)));

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-3" role="group" aria-label="Filter by activity">
        {FILTERS.map((s) => (
          <button key={s} type="button" aria-pressed={status === s}
            onClick={() => setStatus(status === s ? 'ALL' : s)}
            title={ACTIVITY_HINT[s]}
            className={`panel p-4 text-left hover:border-accent hover:bg-accent/5 ${status === s ? 'border-accent' : 'border-border'}`}>
            <div className="text-text-secondary uppercase tracking-wider text-xs">{ACTIVITY_LABEL[s]}</div>
            <div className="font-mono tnum text-xl mt-1">{data.counts[s]}</div>
          </button>
        ))}
      </div>

      <div className="flex items-center gap-3">
        <Input className="flex-1" value={filter} onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by customer, company, or phone…" aria-label="Filter customers" />
        <span className="text-text-tertiary text-sm">
          {status === 'ALL' ? 'All customers' : ACTIVITY_HINT[status]}
        </span>
      </div>

      <div className="panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Last bought</TableHead>
              <TableHead>Usually buys</TableHead>
              <TableHead className="text-right">Last 30 days</TableHead>
              <TableHead className="text-right">30 days before</TableHead>
              <TableHead className="text-right">All time</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((r) => <ActivityRow key={r.id} row={r} onOpen={() => onOpenCustomer(r.id)} />)}
            {visible.length === 0 && (
              <TableRow><TableCell colSpan={7} className="px-4 py-6 text-text-tertiary text-center">
                {status === 'ALL' ? 'No customers match.' : `No customers are ${ACTIVITY_LABEL[status].toLowerCase()}.`}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-text-tertiary text-xs">
        Each customer is judged against how often they usually buy. Spend is after returns; voided sales are left out.
      </p>
    </div>
  );
}

function ActivityRow({ row: r, onOpen }: { row: CustomerActivityRow; onOpen: () => void }) {
  const up = r.spend30Pesewas > r.spendPrev30Pesewas;
  const down = r.spend30Pesewas < r.spendPrev30Pesewas;
  return (
    <TableRow className="cursor-pointer" onClick={onOpen} title="Open what this customer buys">
      <TableCell className="px-4 py-3">
        <button onClick={(e) => { e.stopPropagation(); onOpen(); }}
          className="text-left text-accent hover:underline font-medium">{r.displayName}</button>
        <div className="text-text-tertiary text-xs">
          {r.businessName ? `${r.businessName} · ` : ''}{TYPE_LABEL[r.customerType] ?? r.customerType} · {r.phone}
        </div>
      </TableCell>
      <TableCell className="px-4 py-3">{daysAgoLabel(r.daysSinceLast)}</TableCell>
      <TableCell className="px-4 py-3 text-text-secondary">{gapLabel(r.usualGapDays)}</TableCell>
      <TableCell className="px-4 py-3 text-right font-mono tnum">
        <span className="inline-flex items-center gap-1">
          {up && <ArrowUpIcon aria-label="up" className="size-3.5 text-success" />}
          {down && <ArrowDownIcon aria-label="down" className="size-3.5 text-warning" />}
          {formatMoney(r.spend30Pesewas)}
        </span>
      </TableCell>
      <TableCell className="px-4 py-3 text-right font-mono tnum text-text-secondary">{formatMoney(r.spendPrev30Pesewas)}</TableCell>
      <TableCell className="px-4 py-3 text-right font-mono tnum">{formatMoney(r.lifetimeSpendPesewas)}</TableCell>
      <TableCell className="px-4 py-3"><Badge tone={ACTIVITY_TONE[r.status]}>{ACTIVITY_LABEL[r.status]}</Badge></TableCell>
    </TableRow>
  );
}
