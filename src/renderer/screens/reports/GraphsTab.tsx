// Reports → Overview → Charts. Four groups, one question each: Sales (how is
// it going, when, what), Stock (what runs out, what sits), Money (where does
// it go, who owes) and Staff. A day, product, stock line or customer opens
// what is behind it; `onDrill` is absent where there is nowhere to go (Reports
// opened before a shift), and then those are plain charts.

import { VAT_ENABLED } from '../../../shared/lib/vat';
import { ArrowRightIcon, RefreshCwIcon } from 'lucide-react';
import { Children, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { create } from 'zustand';
import { counter } from '../../lib/ipc';
import { formatMoneyWithCurrency } from '../../../shared/lib/money';
import type { ReportsGraphsResponse } from '../../../shared/types/ipc';
import { BusyHours, ChartCard, EmptyChart, FigureCard, RankedBars, SeriesLegend } from '../../components/chartParts';
import { DateRangePicker, useReportRange } from '../../components/DateRangePicker';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { ReportSkeleton } from '../../components/ReportSkeleton';
import { StockHistoryModal } from '../../components/StockHistoryModal';
import { Button } from '../../components/ui/button';
import { Card } from '../../components/ui/card';
import { Segmented } from '../../components/ui/segmented';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { dayMonth, dayRange, weekdayDayMonth } from '../../lib/chartDates';
import { useChartTheme, type ChartTheme } from '../../lib/chartTheme';

/** Where a chart leads: the sales behind it, or a customer. */
export type ChartDrill =
  | { kind: 'sales'; from: string; to: string; query: string }
  | { kind: 'customer'; customerId: string };

type Group = 'sales' | 'stock' | 'money' | 'staff';
type Measure = 'revenue' | 'profit';
const GROUPS: Array<{ value: Group; label: string }> = [
  { value: 'sales', label: 'Sales' }, { value: 'stock', label: 'Stock' },
  { value: 'money', label: 'Money' }, { value: 'staff', label: 'Staff' },
];

/** Kept while the app is open, so coming back from a day's sales returns here. */
const useChartsView = create<{ group: Group; measure: Measure }>(() => ({ group: 'sales', measure: 'revenue' }));

const money = formatMoneyWithCurrency;

function moneyAxis(pesewas: number): string {
  const cedis = pesewas / 100;
  const abs = Math.abs(cedis);
  return abs >= 1000 ? `${(cedis / 1000).toFixed(abs >= 10_000 ? 0 : 1)}k` : cedis.toFixed(0);
}

function labelize(value: string): string {
  return value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
}

function changePct(now: number, before: number): number | null {
  return before > 0 ? ((now - before) / before) * 100 : null;
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function GraphsTab({ reportAccessToken, onDrill }: {
  reportAccessToken: string; onDrill?: (to: ChartDrill) => void;
}) {
  const [range, setRange] = useReportRange();
  const { group, measure } = useChartsView();
  const [data, setData] = useState<ReportsGraphsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockOf, setStockOf] = useState<{ id: string; name: string } | null>(null);
  const theme = useChartTheme();
  // Presets clicked quickly can answer out of order; keep the newest.
  const seq = useRef(0);

  async function load() {
    const mine = ++seq.current;
    setLoading(true);
    const r = await counter.reportsGraphs({ fromDate: range.fromDate, toDate: range.toDate, reportAccessToken });
    if (mine !== seq.current) return;
    setLoading(false);
    // Never leave the last period's charts under the new dates.
    setData(r.success ? r.data : null);
    setError(r.success ? null : r.error);
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [range.fromDate, range.toDate, reportAccessToken]);

  const openStock = (row: { productId: string; name: string }) => setStockOf({ id: row.productId, name: row.name });

  return (
    <div className="flex flex-col gap-5">
      <Card className="gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented label="Chart group" value={group} onChange={(g) => useChartsView.setState({ group: g })} options={GROUPS} />
          <Button className="min-h-10" onClick={() => void load()} disabled={loading}>
            <RefreshCwIcon aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            {loading ? 'Loading…' : 'Refresh'}
          </Button>
        </div>
        <DateRangePicker value={range} onChange={setRange} />
      </Card>

      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {loading && !data && <ReportSkeleton stats={4} />}

      {data && group === 'sales' && <SalesCharts data={data} theme={theme} measure={measure} onDrill={onDrill} />}
      {data && group === 'stock' && <StockCharts data={data} theme={theme} onOpen={openStock} />}
      {data && group === 'money' && <MoneyCharts data={data} theme={theme} />}
      {data && group === 'staff' && <StaffCharts data={data} theme={theme} />}

      {stockOf && <StockHistoryModal productId={stockOf.id} productName={stockOf.name} onClose={() => setStockOf(null)} />}
    </div>
  );
}

const MEASURES = {
  revenue: { label: 'Revenue', field: 'revenuePesewas', series: 0 },
  profit: { label: 'Gross profit', field: 'netProfitPesewas', series: 1 },
} as const;

function SalesCharts({ data, theme, measure, onDrill }: {
  data: ReportsGraphsResponse; theme: ChartTheme; measure: Measure; onDrill?: (to: ChartDrill) => void;
}) {
  const { totals, previous } = data;
  const days = data.series.length;
  const { label, field, series } = MEASURES[measure];
  const color = theme.series[series]!;
  // Up to a week compares with the same weekdays a week before.
  const against = days === 1 ? 'the same day last week' : days <= 7 ? 'the same days last week' : `the ${days} days before`;
  const average = totals.numSales > 0 ? Math.round(totals.revenuePesewas / totals.numSales) : 0;
  const averageBefore = previous.numSales > 0 ? previous.revenuePesewas / previous.numSales : 0;
  const rows = useMemo(() => data.series.map((d, i) => ({
    ...d, value: d[field], beforeDate: previous.series[i]?.date ?? '', before: previous.series[i]?.[field] ?? 0,
  })), [data, previous, field]);
  const best = rows.reduce<(typeof rows)[number] | null>((a, b) => (b.numSales > 0 && (!a || b.value > a.value) ? b : a), null);
  const openDay = onDrill && ((date: string) => onDrill({ kind: 'sales', from: date, to: date, query: '' }));

  return (
    <>
      <section aria-label="Totals" className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
        <FigureCard label="Revenue" value={money(totals.revenuePesewas)} change={previous.revenueChangePct} against={against} />
        <FigureCard label="Gross profit" value={money(totals.netProfitPesewas)} change={previous.netProfitChangePct} against={against}
          tone={totals.netProfitPesewas < 0 ? 'danger' : undefined} />
        <FigureCard label="Sales" value={totals.numSales.toLocaleString('en-GB')} change={previous.numSalesChangePct} against={against} />
        <FigureCard label="Average sale" value={money(average)} change={changePct(average, averageBefore)} against={against} />
      </section>
      {data.toDate >= localToday() && (
        <p className="-mt-2 text-sm text-text-secondary">Today isn’t over yet, so its figures are still growing.</p>
      )}

      <ChartCard
        title={`${label} by day`}
        caption={days > 1 ? `Dashed line: ${dayRange(previous.fromDate, previous.toDate)}` : undefined}
        actions={<Segmented label="Show" size="sm" value={measure} onChange={(m) => useChartsView.setState({ measure: m })}
          options={[{ value: 'revenue', label: 'Revenue' }, { value: 'profit', label: 'Gross profit' }]} />}
      >
        {days > 1 && (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
              className={openDay ? '[&_.recharts-surface]:cursor-pointer' : undefined}
              onClick={(state) => {
                const i = state?.activeTooltipIndex;
                const row = i == null ? undefined : rows[Number(i)];
                if (row) openDay?.(row.date);
              }}>
              <CartesianGrid stroke={theme.grid} vertical={false} />
              <XAxis dataKey="date" tickFormatter={dayMonth} minTickGap={28} tick={{ fill: theme.label, fontSize: 12 }} tickLine={false} axisLine={{ stroke: theme.axis }} />
              <YAxis tickFormatter={moneyAxis} tick={{ fill: theme.label, fontSize: 12, fontFamily: theme.fontMono }} tickLine={false} axisLine={false} width={48} />
              <Tooltip cursor={{ stroke: theme.axis }} content={({ active, payload }) => {
                const row = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                if (!active || !row) return null;
                return (
                  <TooltipBox theme={theme} title={weekdayDayMonth(row.date)} hint={openDay ? 'Click to see these sales' : undefined} lines={[
                    [label, money(row.value)], ['Sales', String(row.numSales)], [weekdayDayMonth(row.beforeDate), money(row.before)],
                  ]} />
                );
              }} />
              <ReferenceLine y={0} stroke={theme.axis} />
              <Line type="linear" dataKey="before" stroke={theme.label} strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
              <Area type="linear" dataKey="value" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
        {best ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-text-secondary">
            <span>
              {days > 1 ? 'Best day: ' : ''}<strong className="text-text-primary">{weekdayDayMonth(best.date)}</strong>,{' '}
              <span className="font-mono tnum">{money(best.value)}</span>
            </span>
            {openDay && (
              <Button variant="secondary" onClick={() => openDay(best.date)}>
                See these sales <ArrowRightIcon aria-hidden="true" />
              </Button>
            )}
          </div>
        ) : <EmptyChart>No sales in this period.</EmptyChart>}
        {best && days > 1 && (
          <details className="text-sm">
            <summary className="w-fit cursor-pointer rounded py-1 text-text-secondary outline-none hover:text-text-primary focus-visible:ring-3 focus-visible:ring-accent/40">Every day as a list</summary>
            <div className="mt-2 max-h-80 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Day</TableHead>
                    <TableHead className="text-right">Revenue</TableHead>
                    <TableHead className="text-right">Gross profit</TableHead>
                    <TableHead className="text-right">Sales</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.date}>
                      <TableCell>
                        {openDay && row.numSales > 0
                          ? <Button variant="link" className="min-h-8 px-0" onClick={() => openDay(row.date)}>{weekdayDayMonth(row.date)}</Button>
                          : weekdayDayMonth(row.date)}
                      </TableCell>
                      <TableCell className="text-right font-mono tnum">{money(row.revenuePesewas)}</TableCell>
                      <TableCell className="text-right font-mono tnum">{money(row.netProfitPesewas)}</TableCell>
                      <TableCell className="text-right font-mono tnum">{row.numSales}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </details>
        )}
      </ChartCard>

      <Columns>
        <ChartCard title="Busy hours" caption={days > 7 ? 'Average sales in each hour. Shaded with no number: less than one.' : 'Sales in each hour of the day'}>
          <BusyHours hours={data.busyHours} dates={data.series.map((d) => d.date)} />
        </ChartCard>
        <ChartCard title="Best products by profit" caption={onDrill ? 'Choose one to see its sales' : undefined}>
          <RankedBars label="Best products by profit" color={theme.series[1]!} rows={data.topProductsByProfit.map((p) => ({
            key: p.productId, label: p.name, amount: p.grossProfitPesewas, value: money(p.grossProfitPesewas),
            detail: `${money(p.revenuePesewas)} revenue`,
            action: 'See its sales',
            onSelect: onDrill && (() => onDrill({ kind: 'sales', from: data.fromDate, to: data.toDate, query: p.sku })),
          }))} />
        </ChartCard>
        <ChartCard title="Categories by revenue">
          <RankedBars label="Categories by revenue" color={theme.series[0]!} rows={[...data.categoryProfit]
            .sort((a, b) => b.revenuePesewas - a.revenuePesewas)
            .map((c) => ({
              key: c.category, label: labelize(c.category), amount: c.revenuePesewas, value: money(c.revenuePesewas),
              detail: `${money(c.grossProfitPesewas)} gross profit`,
            }))} />
        </ChartCard>
        <ChartCard title="Best customers" caption={onDrill ? 'Choose one to see what they buy' : undefined}>
          <RankedBars label="Best customers" color={theme.series[0]!} rows={data.customerValue.map((c) => ({
            key: c.customerId, label: c.name, amount: c.revenuePesewas, value: money(c.revenuePesewas),
            detail: count(c.numSales, 'sale'),
            action: 'See what they buy',
            onSelect: onDrill && (() => onDrill({ kind: 'customer', customerId: c.customerId })),
          }))} />
        </ChartCard>
      </Columns>
    </>
  );
}

/** Only what needs a decision: stock that lasts longer isn't running out, and
 *  something sold this week isn't slow. */
const RUNNING_OUT_DAYS = 30;
const SLOW_DAYS = 7;

function StockCharts({ data, theme, onOpen }: {
  data: ReportsGraphsResponse; theme: ChartTheme; onOpen: (row: { productId: string; name: string }) => void;
}) {
  const running = data.stockoutForecast.filter((r) => r.daysCover != null && r.daysCover <= RUNNING_OUT_DAYS);
  const slow = data.slowStock.filter((r) => r.daysSinceLastSale == null || r.daysSinceLastSale >= SLOW_DAYS);
  return (
    <Columns>
      <ChartCard title="Running out" caption="Lasts 30 days or less at the speed it sells now. Choose one for its stock history.">
        <RankedBars label="Running out" color={theme.series[0]!} rows={running.map((r) => {
          const days = r.daysCover!;
          const urgent = days < 3;
          return {
            key: r.productId, label: r.name, amount: Math.max(0, days),
            value: r.unitsOnHand <= 0 ? 'Out of stock' : days < 1 ? 'Under 1 day' : count(Math.floor(days), 'day'),
            detail: `${urgent ? 'Order now · ' : days < 7 ? 'Order soon · ' : ''}${Math.max(0, r.unitsOnHand).toLocaleString('en-GB')} left, sells ${r.avgDailyUnitsSold.toFixed(1)} a day`,
            color: urgent ? 'var(--color-danger)' : days < 7 ? 'var(--color-warning)' : undefined,
            action: 'See its stock history', onSelect: () => onOpen(r),
          };
        })} />
      </ChartCard>
      <ChartCard title="Money sitting in slow stock"
        caption={<>Not sold for a week or more, out of <span className="font-mono tnum">{money(data.totals.stockAtCostPesewas)}</span> of stock at cost</>}>
        <RankedBars label="Money sitting in slow stock" color={theme.series[0]!} rows={slow.map((r) => ({
          key: r.productId, label: r.name, amount: r.stockValuePesewas, value: money(r.stockValuePesewas),
          detail: r.daysSinceLastSale == null ? 'Never sold' : `Last sold ${r.daysSinceLastSale === 0 ? 'today' : `${count(r.daysSinceLastSale, 'day')} ago`}`,
          action: 'See its stock history', onSelect: () => onOpen(r),
        }))} />
      </ChartCard>
    </Columns>
  );
}

type OutKey = 'supplierPaymentsPesewas' | 'expensesPesewas' | 'drawingsPesewas';

function MoneyCharts({ data, theme }: { data: ReportsGraphsResponse; theme: ChartTheme }) {
  const { totals } = data;
  const red = theme.series[3]!;
  const blue = theme.series[4]!;
  const orange = theme.series[2]!;
  const [hidden, setHidden] = useState<ReadonlySet<OutKey>>(new Set());
  const outSeries: Array<{ key: OutKey; label: string; color: string }> = [
    { key: 'supplierPaymentsPesewas', label: 'Supplier payments', color: orange },
    { key: 'expensesPesewas', label: 'Expenses', color: red },
    { key: 'drawingsPesewas', label: 'Drawings', color: blue },
  ];
  const totalOut = data.moneyOut.reduce((sum, r) => sum + r.amountPesewas, 0);
  // A no-VAT shop charges no tax; its supplier prices would otherwise read as a
  // tax credit it can't claim.
  const hasTax = VAT_ENABLED && data.series.some((d) => d.taxPayablePesewas !== 0);
  const hasDelivery = data.deliveryByDay.length > 0;
  const axes = (
    <>
      <CartesianGrid stroke={theme.grid} vertical={false} />
      <XAxis dataKey="date" tickFormatter={dayMonth} minTickGap={28} tick={{ fill: theme.label, fontSize: 12 }} tickLine={false} axisLine={{ stroke: theme.axis }} />
      <YAxis tickFormatter={moneyAxis} tick={{ fill: theme.label, fontSize: 12, fontFamily: theme.fontMono }} tickLine={false} axisLine={false} width={48} />
      <ReferenceLine y={0} stroke={theme.axis} />
    </>
  );
  const margin = { top: 8, right: 12, bottom: 0, left: 0 };

  return (
    <>
      <section aria-label="Totals" className={`grid grid-cols-2 gap-3 ${hasTax ? '@4xl:grid-cols-3' : '@4xl:grid-cols-5'}`}>
        <FigureCard label="Money out" value={money(totalOut)} />
        <FigureCard label="Supplier payments" value={money(totals.supplierPaymentsPesewas)} />
        <FigureCard label="Expenses" value={money(totals.expensesPesewas)} />
        <FigureCard label="Drawings" value={money(totals.drawingsPesewas)} />
        <FigureCard label="Customers owe now" value={money(totals.creditOutstandingPesewas)} />
        {hasTax && (
          <FigureCard label={totals.taxPayablePesewas < 0 ? 'Tax credit' : 'Tax to pay'} value={money(Math.abs(totals.taxPayablePesewas))} />
        )}
      </section>
      <Columns>
        <ChartCard title="Where the money went">
          <RankedBars label="Where the money went" color={red} rows={[...data.moneyOut]
            .sort((a, b) => b.amountPesewas - a.amountPesewas)
            .map((r) => ({
              key: r.kind, label: r.kind, amount: r.amountPesewas, value: money(r.amountPesewas),
              detail: `${Math.round((r.amountPesewas / totalOut) * 100)}% of money out`,
            }))} />
        </ChartCard>
        <ChartCard title="Money out by day" caption={totals.taxPaidPesewas > 0 ? 'Tax payments are not on this chart' : undefined}
          actions={<SeriesLegend items={outSeries} hidden={hidden} onToggle={(key) => setHidden((h) => {
            const next = new Set(h);
            if (!next.delete(key)) next.add(key);
            return next;
          })} />}>
          {totals.supplierPaymentsPesewas + totals.expensesPesewas + totals.drawingsPesewas === 0 ? <EmptyChart /> : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.series} margin={margin} barGap={2}>
                {axes}
                <Tooltip cursor={{ fill: theme.grid, fillOpacity: 0.4 }} content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as ReportsGraphsResponse['series'][number] | undefined;
                  if (!active || !row) return null;
                  return <TooltipBox theme={theme} title={weekdayDayMonth(row.date)}
                    lines={outSeries.filter((s) => !hidden.has(s.key)).map((s) => [s.label, money(row[s.key])])} />;
                }} />
                {outSeries.filter((s) => !hidden.has(s.key)).map((s) => (
                  <Bar key={s.key} dataKey={s.key} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
        <ChartCard title="Expenses by type">
          <RankedBars label="Expenses by type" color={red} rows={data.expensesByCategory.map((r) => ({
            key: r.category, label: labelize(r.category), amount: r.amountPesewas, value: money(r.amountPesewas),
          }))} />
        </ChartCard>
        <ChartCard title="Drawings by type">
          <RankedBars label="Drawings by type" color={blue} rows={data.drawingsByCategory.map((r) => ({
            key: r.category, label: labelize(r.category), amount: r.amountPesewas, value: money(r.amountPesewas),
          }))} />
        </ChartCard>
        <ChartCard title="How long customers have owed" caption="As of now, whatever dates you choose">
          <RankedBars label="How long customers have owed" color={theme.series[7]!} rows={data.creditAging.map((r) => ({
            key: r.bucket, label: r.bucket, amount: r.amountPesewas, value: money(r.amountPesewas), detail: count(r.customerCount, 'customer'),
          }))} />
        </ChartCard>
        {hasTax && (
          <ChartCard title="Tax by day" caption="Below the line is a tax credit">
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.series} margin={margin}>
                {axes}
                <Tooltip cursor={{ fill: theme.grid, fillOpacity: 0.4 }} content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as ReportsGraphsResponse['series'][number] | undefined;
                  if (!active || !row) return null;
                  const tax = row.taxPayablePesewas;
                  return <TooltipBox theme={theme} title={weekdayDayMonth(row.date)} lines={[[tax < 0 ? 'Tax credit' : 'Tax to pay', money(Math.abs(tax))]]} />;
                }} />
                <Bar dataKey="taxPayablePesewas" fill={theme.series[2]!} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        )}
        {hasDelivery && (
          <ChartCard title="Delivery profit by day" caption="Fees charged, less what the deliveries cost">
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.deliveryByDay} margin={margin}>
                {axes}
                <Tooltip cursor={{ fill: theme.grid, fillOpacity: 0.4 }} content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as ReportsGraphsResponse['deliveryByDay'][number] | undefined;
                  if (!active || !row) return null;
                  return <TooltipBox theme={theme} title={weekdayDayMonth(row.date)} lines={[
                    ['Fees', money(row.deliveryFeePesewas)], ['Costs', money(row.deliveryCostPesewas)], ['Profit', money(row.deliveryProfitPesewas)],
                  ]} />;
                }} />
                <Bar dataKey="deliveryProfitPesewas" fill={theme.series[1]!} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        )}
      </Columns>
    </>
  );
}

function StaffCharts({ data, theme }: { data: ReportsGraphsResponse; theme: ChartTheme }) {
  return (
    <Columns>
      <ChartCard title="Cash differences when closing" caption="Short and over added together, for each worker">
        <RankedBars label="Cash differences when closing" color={theme.series[7]!} rows={data.cashVarianceByWorker.map((w) => {
          const net = w.netVariancePesewas;
          return {
            key: w.workerId, label: w.workerName, amount: w.totalAbsoluteVariancePesewas, value: money(w.totalAbsoluteVariancePesewas),
            detail: `${count(w.closedShifts, 'shift')} closed · ${net === 0 ? 'evens out' : `${money(Math.abs(net))} ${net < 0 ? 'short' : 'over'} overall`}`,
          };
        })} />
      </ChartCard>
      {data.deliveryByDriver.length > 0 && (
        <ChartCard title="Delivery profit by driver">
          <RankedBars label="Delivery profit by driver" color={theme.series[1]!} rows={data.deliveryByDriver.map((d) => ({
            key: d.driverId, label: d.driverName, amount: d.deliveryProfitPesewas, value: money(d.deliveryProfitPesewas),
            detail: `${d.deliveredCount} delivered · ${d.failedCount} failed`,
          }))} />
        </ChartCard>
      )}
    </Columns>
  );
}

/** Cards dealt left, right, left… into two stacks, so a short card never
 *  leaves a hole beside a tall one. One stack on a narrow screen. */
function Columns({ children }: { children: ReactNode }) {
  const cards = Children.toArray(children);
  if (cards.length === 1) return <>{cards}</>;
  return (
    <section className="grid grid-cols-1 items-start gap-5 @4xl:grid-cols-2">
      {[0, 1].map((side) => (
        <div key={side} className="flex min-w-0 flex-col gap-5">{cards.filter((_, i) => i % 2 === side)}</div>
      ))}
    </section>
  );
}

function TooltipBox({ theme, title, lines, hint }: {
  theme: ChartTheme; title: string; lines: Array<[string, string]>; hint?: string;
}) {
  return (
    <div style={{ ...theme.tooltip, padding: '8px 12px' }}>
      <div className="font-semibold">{title}</div>
      {lines.map(([name, value]) => (
        <div key={name} className="flex justify-between gap-4"><span>{name}</span><span className="font-mono tnum">{value}</span></div>
      ))}
      {hint && <div className="mt-1 text-text-secondary">{hint}</div>}
    </div>
  );
}
