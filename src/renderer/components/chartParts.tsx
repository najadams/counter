// Chart pieces shared by the reports: the card a chart sits in, ranked bars
// (plain HTML, so each row is a real button when it opens something), the
// busy-hours grid, a legend that hides and shows series, and a trend line
// small enough for a figure card.

import { TrendingDownIcon, TrendingUpIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { WEEKDAYS, weekdayOf } from '../lib/chartDates';
import { Card } from './ui/card';

export function ChartCard({ title, caption, actions, className, children }: {
  title: string; caption?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <Card role="group" aria-label={title} className={cn('min-w-0 gap-3 p-4 sm:p-5', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-text-primary">{title}</h3>
          {caption && <p className="mt-0.5 text-sm text-text-secondary">{caption}</p>}
        </div>
        {actions}
      </div>
      {children}
    </Card>
  );
}

export function EmptyChart({ children = 'Nothing in this period.' }: { children?: ReactNode }) {
  return <p className="py-10 text-center text-sm text-text-secondary">{children}</p>;
}

/** A figure with how it moved. `change` is a percentage; null = nothing to compare. */
export function FigureCard({ label, value, change, against, tone }: {
  label: string; value: string; change?: number | null; against?: string; tone?: 'danger' | 'success';
}) {
  return (
    <Card className="min-w-0 gap-1 p-4">
      <div className="text-sm text-text-secondary">{label}</div>
      <div className={cn('font-mono tnum text-xl font-semibold', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success')}>{value}</div>
      {change !== undefined && (
        change === null
          ? <div className="text-xs text-text-tertiary">Nothing to compare with</div>
          : (
            <div className="flex flex-wrap items-center gap-x-1 text-xs text-text-secondary">
              {Math.abs(change) < 0.5 ? 'About the same as' : (
                <>
                  <span className={cn('inline-flex items-center gap-1 font-semibold', change > 0 ? 'text-success' : 'text-danger')}>
                    {change > 0 ? <TrendingUpIcon aria-hidden="true" className="size-3.5" /> : <TrendingDownIcon aria-hidden="true" className="size-3.5" />}
                    <span className="font-mono tnum">{Math.abs(change).toFixed(0)}%</span> {change > 0 ? 'up' : 'down'}
                  </span>{' '}on
                </>
              )}{' '}{against}
            </div>
          )
      )}
    </Card>
  );
}

export interface RankedRow {
  key: string;
  label: string;
  /** Decides the bar's length; a negative value draws a red bar. */
  amount: number;
  /** The figure shown at the right. */
  value: string;
  detail?: string;
  /** Overrides the bar colour, always beside words that say the same. */
  color?: string;
  onSelect?: () => void;
  /** What selecting does, for screen readers: "See its sales". */
  action?: string;
}

export function RankedBars({ rows, color, label }: { rows: RankedRow[]; color: string; label: string }) {
  if (rows.length === 0) return <EmptyChart />;
  const max = Math.max(...rows.map((r) => Math.abs(r.amount)), 0);
  return (
    <ul aria-label={label} className="-mx-2 flex flex-col">
      {rows.map((row) => {
        const width = max > 0 ? Math.max(1, (Math.abs(row.amount) / max) * 100) : 0;
        const body = (
          <>
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-medium text-text-primary" title={row.label}>{row.label}</span>
              <span className="shrink-0 font-mono tnum text-sm text-text-primary">{row.value}</span>
            </span>
            <span aria-hidden="true" className="block h-2 rounded-sm bg-bg-deep">
              <span className="block h-full rounded-r-sm" style={{ width: `${width}%`, backgroundColor: row.amount < 0 ? 'var(--color-danger)' : row.color ?? color }} />
            </span>
            {row.detail && <span className="text-xs text-text-secondary">{row.detail}</span>}
          </>
        );
        return (
          <li key={row.key}>
            {row.onSelect ? (
              <button type="button" onClick={row.onSelect} title={row.action}
                className="flex min-h-11 w-full flex-col justify-center gap-1.5 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-accent/8 focus-visible:ring-3 focus-visible:ring-accent/40">
                {body}
                {row.action && <span className="sr-only">{row.action}</span>}
              </button>
            ) : <div className="flex flex-col gap-1.5 px-2 py-2">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/** Legend entries that hide and show their series. The last one shown stays. */
export function SeriesLegend<K extends string>({ items, hidden, onToggle }: {
  items: Array<{ key: K; label: string; color: string }>;
  hidden: ReadonlySet<K>;
  onToggle: (key: K) => void;
}) {
  const shown = items.filter((i) => !hidden.has(i.key)).length;
  return (
    <div role="group" aria-label="Show or hide" className="flex flex-wrap gap-1">
      {items.map((item) => {
        const on = !hidden.has(item.key);
        return (
          <button key={item.key} type="button" aria-pressed={on} disabled={on && shown === 1} onClick={() => onToggle(item.key)}
            className={cn('inline-flex min-h-8 items-center gap-2 rounded-lg px-2 text-sm outline-none hover:not-disabled:bg-accent/8 focus-visible:ring-3 focus-visible:ring-accent/40',
              on ? 'text-text-primary' : 'text-text-tertiary line-through')}>
            <span aria-hidden="true" className="size-3 rounded-sm border-2" style={{ borderColor: item.color, backgroundColor: on ? item.color : 'transparent' }} />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export interface BusyHour { weekday: number; hour: number; numSales: number }

/** Each weekday's average sales in an hour, over the days `dates` covers. */
export function busyHourGrid(hours: BusyHour[], dates: string[]) {
  const days = new Map<number, number>();
  for (const date of dates) days.set(weekdayOf(date), (days.get(weekdayOf(date)) ?? 0) + 1);
  const used = hours.filter((h) => h.numSales > 0 && days.has(h.weekday));
  if (used.length === 0) return null;
  const first = Math.min(...used.map((h) => h.hour));
  const last = Math.max(...used.map((h) => h.hour));
  const average = new Map(used.map((h) => [`${h.weekday}-${h.hour}`, h.numSales / days.get(h.weekday)!]));
  const busiest = used.reduce((a, b) => (average.get(`${b.weekday}-${b.hour}`)! > average.get(`${a.weekday}-${a.hour}`)! ? b : a));
  return {
    // Monday first, like the date presets.
    weekdays: [1, 2, 3, 4, 5, 6, 0].filter((d) => days.has(d)),
    hours: Array.from({ length: last - first + 1 }, (_, i) => first + i),
    averaged: [...days.values()].some((n) => n > 1),
    at: (weekday: number, hour: number) => average.get(`${weekday}-${hour}`) ?? 0,
    busiest: { weekday: busiest.weekday, hour: busiest.hour, sales: average.get(`${busiest.weekday}-${busiest.hour}`)! },
  };
}

function salesCount(n: number): string {
  if (n > 0 && n < 1) return '<1';
  return String(Math.round(n));
}

export function BusyHours({ hours, dates }: { hours: BusyHour[]; dates: string[] }) {
  const grid = busyHourGrid(hours, dates);
  if (!grid) return <EmptyChart>No sales in this period.</EmptyChart>;
  const { busiest } = grid;
  return (
    <>
      <p className="text-sm text-text-secondary">
        Busiest: <strong className="text-text-primary">{WEEKDAYS[busiest.weekday]} {busiest.hour}:00 to {busiest.hour + 1}:00</strong>,
        {' '}{grid.averaged ? 'about ' : ''}{salesCount(busiest.sales)} {salesCount(busiest.sales) === '1' ? 'sale' : 'sales'}
      </p>
      {/* relative: the hidden figures are absolutely placed, and must scroll
          with the table instead of widening the page on a phone. */}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-md table-fixed border-separate border-spacing-0.5 text-center font-mono tnum text-xs">
          <caption className="sr-only">{grid.averaged ? 'Average sales by weekday and hour' : 'Sales by weekday and hour'}</caption>
          <thead>
            <tr>
              <td className="w-10" />
              {grid.hours.map((h) => <th key={h} scope="col" className="pb-1 font-normal text-text-secondary">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {grid.weekdays.map((day) => (
              <tr key={day}>
                <th scope="row" className="pr-2 text-left font-sans font-normal text-text-secondary">{WEEKDAYS[day]}</th>
                {grid.hours.map((h) => {
                  const n = grid.at(day, h);
                  // Tints stop at 45% so the figure stays readable on every theme.
                  const strength = n > 0 ? 8 + (n / busiest.sales) * 37 : 0;
                  return (
                    <td key={h} className="h-8 rounded-sm text-text-primary"
                      title={`${WEEKDAYS[day]} ${h}:00, ${salesCount(n)} ${salesCount(n) === '1' ? 'sale' : 'sales'}`}
                      style={{ backgroundColor: n > 0 ? `color-mix(in srgb, var(--color-accent) ${strength.toFixed(0)}%, transparent)` : 'var(--color-bg-deep)' }}>
                      {n >= 1 ? salesCount(n) : <span className="sr-only">{salesCount(n)}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** A line with no axes, for the corner of a figure card. */
export function TrendLine({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2 || values.every((v) => v === 0)) return null;
  const max = Math.max(...values);
  const min = Math.min(0, ...values);
  const y = (v: number) => 26 - ((v - min) / (max - min || 1)) * 24;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 28" preserveAspectRatio="none" className="mt-1 h-8 w-full text-accent">
      <title>{label}</title>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
