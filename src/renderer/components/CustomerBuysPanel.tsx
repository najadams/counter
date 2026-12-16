// A customer's page → What they buy: headline, products bought in the period
// (in the product's own units), products they stopped buying, and spend by
// month. Read-only; the numbers come from customerActivity.ts in main.

import { useEffect, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { counter } from '../lib/ipc';
import { formatMoney, formatMoneyWithCurrency } from '../../shared/lib/money';
import type { CustomerProductInsights } from '../../shared/types/ipc';
import { Badge } from './ui/badge';
import { Segmented } from './ui/segmented';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { ACTIVITY_LABEL, ACTIVITY_TONE, daysAgoLabel, gapLabel } from './CustomerActivityView';

type Period = '30' | '90' | '365' | 'all';
const PERIODS: Array<{ value: Period; label: string }> = [
  { value: '30', label: '30 days' }, { value: '90', label: '90 days' },
  { value: '365', label: '1 year' }, { value: 'all', label: 'All' },
];

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  const from = Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`);
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  return Math.max(0, Math.floor((today - from) / 86_400_000));
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function CustomerBuysPanel({ customerId }: { customerId: string }) {
  const [period, setPeriod] = useState<Period>('90');
  const [data, setData] = useState<CustomerProductInsights | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void counter.customerProductInsights(customerId, period === 'all' ? null : Number(period)).then((r) => {
      if (cancelled) return;
      if (r.success) { setData(r.data); setError(null); } else setError(r.error);
    });
    return () => { cancelled = true; };
  }, [customerId, period]);

  if (error) return <div className="panel border-danger p-4 text-danger text-sm">{error}</div>;
  if (!data) return <div className="text-text-tertiary text-sm">Loading…</div>;

  const periodWord = period === 'all' ? 'all time' : period === '365' ? 'the last year' : `the last ${period} days`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Badge tone={ACTIVITY_TONE[data.status]}>{ACTIVITY_LABEL[data.status]}</Badge>
          <span className="text-sm text-text-secondary">
            Last bought {daysAgoLabel(daysSince(data.lastPurchaseAt))}
            {data.usualGapDays != null && <> · usually {gapLabel(data.usualGapDays)}</>}
          </span>
        </div>
        <Segmented label="Period" size="sm" value={period} onChange={setPeriod} options={PERIODS} />
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Stat label={`Spend, ${periodWord}`} value={formatMoneyWithCurrency(data.spendPesewas)} />
        <Stat label="Visits" value={String(data.visits)} />
        <Stat label="Average a visit" value={formatMoneyWithCurrency(data.averagePerVisitPesewas)} />
      </div>

      <div className="grid lg:grid-cols-[2fr_1fr] gap-4 items-start">
        <div className="panel overflow-hidden">
          <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Products</div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Quantity</TableHead>
                <TableHead className="text-right">Spend</TableHead>
                <TableHead className="text-right">Times</TableHead>
                <TableHead>Last bought</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.products.map((p) => {
                const prev = p.previousSpendPesewas;
                const trend = prev == null ? null : p.spendPesewas > prev ? 'up' : p.spendPesewas < prev ? 'down' : null;
                return (
                  <TableRow key={p.productId}>
                    <TableCell className="px-4 py-2">
                      <div className="font-medium">{p.name}</div>
                      <div className="text-text-tertiary text-xs font-mono">{p.sku}</div>
                    </TableCell>
                    <TableCell className="px-4 py-2 font-mono tnum text-sm">{p.quantityDisplay}</TableCell>
                    <TableCell className="px-4 py-2 text-right font-mono tnum">
                      <span className="inline-flex items-center gap-1"
                        title={prev == null ? undefined : `Period before: ${formatMoney(prev)}`}>
                        {trend === 'up' && <ArrowUpIcon aria-label="more than the period before" className="size-3.5 text-success" />}
                        {trend === 'down' && <ArrowDownIcon aria-label="less than the period before" className="size-3.5 text-warning" />}
                        {formatMoney(p.spendPesewas)}
                      </span>
                    </TableCell>
                    <TableCell className="px-4 py-2 text-right font-mono tnum">{p.timesBought}</TableCell>
                    <TableCell className="px-4 py-2 text-sm text-text-secondary">{shortDate(p.lastBoughtAt)}</TableCell>
                  </TableRow>
                );
              })}
              {data.products.length === 0 && (
                <TableRow><TableCell colSpan={5} className="px-4 py-6 text-text-tertiary text-center">
                  Nothing bought in {periodWord}.
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-col gap-4">
          <div className="panel">
            <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Stopped buying</div>
            <ul className="divide-y divide-border text-sm">
              {data.stoppedBuying.map((s) => (
                <li key={s.productId} className="px-4 py-2">
                  <div className="font-medium">{s.name}</div>
                  <div className="text-text-tertiary text-xs">
                    Bought {s.timesBought} times · last {s.daysSince} days ago ({shortDate(s.lastBoughtAt)})
                  </div>
                </li>
              ))}
              {data.stoppedBuying.length === 0 && (
                <li className="px-4 py-3 text-text-tertiary">Still buying everything they buy regularly.</li>
              )}
            </ul>
          </div>
          <MonthlyBars monthly={data.monthly} />
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel p-4">
      <div className="text-text-secondary uppercase tracking-wider text-xs">{label}</div>
      <div className="font-mono tnum text-xl mt-1">{value}</div>
    </div>
  );
}

/** Spend by month, last 12 months. One series, so no legend; each bar names its month and amount. */
function MonthlyBars({ monthly }: { monthly: CustomerProductInsights['monthly'] }) {
  const max = Math.max(0, ...monthly.map((m) => m.spendPesewas));
  const label = (month: string) => new Date(`${month}-01T00:00:00.000Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });
  return (
    <div className="panel">
      <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Spend by month</div>
      <div className="px-4 pt-4 pb-2">
        <div className="flex items-end gap-0.5 h-28 border-b border-border-subtle" role="list" aria-label="Spend by month, last 12 months">
          {monthly.map((m) => {
            const pct = max > 0 ? Math.max(0, m.spendPesewas) / max * 100 : 0;
            const text = `${label(m.month)} ${m.month.slice(0, 4)}: ${formatMoneyWithCurrency(m.spendPesewas)}`;
            return (
              <div key={m.month} role="listitem" aria-label={text} title={text}
                className="group relative flex-1 h-full flex items-end justify-center">
                <div className="w-full max-w-4 rounded-t bg-accent group-hover:opacity-80"
                  style={{ height: pct > 0 ? `max(${pct}%, 2px)` : 0 }} />
              </div>
            );
          })}
        </div>
        <div className="flex gap-0.5 mt-1 text-[10px] text-text-tertiary">
          {monthly.map((m, i) => (
            <span key={m.month} className="flex-1 text-center">{i % 3 === 2 ? label(m.month) : ''}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
