// @vitest-environment jsdom
// Reports → Charts: groups, what a chart opens, dates and losses as staff in
// Ghana read them, and Back returning to the charts.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportsGraphsResponse } from '../src/shared/types/ipc';

const api = vi.hoisted(() => ({
  reportsGraphs: vi.fn(), searchSales: vi.fn(), stockHistoryForProduct: vi.fn(),
  listCustomersByOutstanding: vi.fn(), customerAgingSummary: vi.fn(), debtChaseList: vi.fn(),
  customerOverview: vi.fn(), customerOpenSales: vi.fn(), debtCollectionGet: vi.fn(), customerProductInsights: vi.fn(),
}));
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  if (typeof window !== 'undefined') {
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  }
});
vi.mock('../src/renderer/lib/ipc', () => ({ counter: api }));

import { GraphsTab } from '../src/renderer/screens/reports/GraphsTab';
import VoidSaleScreen from '../src/renderer/screens/VoidSaleScreen';
import CustomersScreen from '../src/renderer/screens/CustomersScreen';
import { busyHourGrid } from '../src/renderer/components/chartParts';
import { dayMonth, dayRange, weekdayDayMonth } from '../src/renderer/lib/chartDates';

const day = (date: string, revenue: number, profit: number, sales: number) => ({
  date, revenuePesewas: revenue, netProfitPesewas: profit, numSales: sales,
  taxPayablePesewas: 0, expensesPesewas: 5_000, drawingsPesewas: 2_000, supplierPaymentsPesewas: 15_000,
});
const data: ReportsGraphsResponse = {
  fromDate: '2026-12-05', toDate: '2026-12-06',
  totals: {
    revenuePesewas: 150_000, netProfitPesewas: -4_000, taxPayablePesewas: 0, expensesPesewas: 10_000, drawingsPesewas: 4_000,
    supplierPaymentsPesewas: 30_000, taxPaidPesewas: 0, creditOutstandingPesewas: 7_000, stockAtCostPesewas: 900_000, numSales: 10,
  },
  series: [day('2026-12-05', 100_000, -9_000, 6), day('2026-12-06', 50_000, 5_000, 4)],
  previous: {
    fromDate: '2026-11-28', toDate: '2026-11-29', revenuePesewas: 100_000, netProfitPesewas: 8_000, numSales: 8,
    revenueChangePct: 50, netProfitChangePct: -150, numSalesChangePct: 25,
    series: [{ date: '2026-11-28', revenuePesewas: 60_000, netProfitPesewas: 5_000 }, { date: '2026-11-29', revenuePesewas: 40_000, netProfitPesewas: 3_000 }],
  },
  busyHours: [{ weekday: 6, hour: 18, numSales: 6, revenuePesewas: 100_000 }, { weekday: 0, hour: 12, numSales: 4, revenuePesewas: 50_000 }],
  topProductsByProfit: [{ productId: 'p1', sku: 'STAR-330', name: 'Star 330ml', category: 'BEER', unitsSold: 40, revenuePesewas: 80_000, grossProfitPesewas: 12_000, marginBps: 1500 }],
  categoryProfit: [], slowStock: [],
  customerValue: [{ customerId: 'cu-1', name: 'Auntie Esi', revenuePesewas: 60_000, numSales: 1, avgBasketPesewas: 60_000, lastPurchaseAt: '2026-12-05T10:00:00.000Z', abcClass: 'A' }],
  creditAging: [], expensesByCategory: [], drawingsByCategory: [],
  moneyOut: [{ kind: 'Supplier payments', amountPesewas: 30_000 }, { kind: 'Drawings', amountPesewas: 4_000 }, { kind: 'Expenses', amountPesewas: 10_000 }],
  stockoutForecast: [{ productId: 'p2', sku: 'CLUB', name: 'Club 330ml', category: 'BEER', unitsOnHand: 20, unitsSold: 80, avgDailyUnitsSold: 10, daysCover: 2, reorderThreshold: 0, stockValuePesewas: 100 }],
  cashVarianceByWorker: [], deliveryByDay: [], deliveryByDriver: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.reportsGraphs.mockResolvedValue({ success: true, data });
  api.searchSales.mockResolvedValue({ success: true, data: { sales: [], hasMore: false, workers: [] } });
  api.stockHistoryForProduct.mockResolvedValue({ success: true, data: { rows: [], currentOnHand: 20 } });
  api.listCustomersByOutstanding.mockResolvedValue({ success: true, data: { customers: [] } });
  for (const f of [api.customerAgingSummary, api.debtChaseList, api.customerOpenSales, api.debtCollectionGet, api.customerProductInsights]) {
    f.mockResolvedValue({ success: false, error: 'not in this test' });
  }
  api.customerOverview.mockResolvedValue({ success: true, data: {
    id: 'cu-1', displayName: 'Auntie Esi', businessName: null, phone: '+233244000001', customerType: 'RETAIL',
    alternatePhone: null, locationDescription: null, cashOnly: false, creditLimitPesewas: 0, creditTermsDays: 0,
    preferredChannel: null, notes: null, cachedBalancePesewas: 0, trueBalancePesewas: 0, driftPesewas: 0,
    blocked: false, blockedReason: null, utilizationBps: 0, ageOfOldestUnpaidDays: null,
    agingBuckets: { bucket0_30: 0, bucket31_60: 0, bucket61_90: 0, bucket90_plus: 0 }, recentSales: [], recentPayments: [],
  } });
});
afterEach(() => cleanup());

describe('Charts', () => {
  it('writes dates day first, whatever the PC is set to', () => {
    expect(dayMonth('2026-12-05')).toBe('5 Dec');
    expect(weekdayDayMonth('2026-12-05')).toBe('Sat 5 Dec');
    expect(dayRange('2026-11-28', '2026-11-29')).toBe('28 Nov to 29 Nov');
  });

  it('shows a loss as a loss, and compares with the period before', async () => {
    render(<GraphsTab reportAccessToken="t" />);
    const totals = await screen.findByRole('region', { name: 'Totals' });
    expect(within(totals).getByText('GHS -40.00')).toHaveClass('text-danger');
    expect(within(totals).getByText('50%')).toBeInTheDocument();
    expect(within(totals).getAllByText(/the same days last week/)).toHaveLength(4);
  });

  it('opens the sales behind a day, the list, and a product', async () => {
    const onDrill = vi.fn();
    render(<GraphsTab reportAccessToken="t" onDrill={onDrill} />);
    fireEvent.click(await screen.findByRole('button', { name: /See these sales/ }));
    expect(onDrill).toHaveBeenLastCalledWith({ kind: 'sales', from: '2026-12-05', to: '2026-12-05', query: '' });
    fireEvent.click(screen.getByText('Sun 6 Dec', { selector: 'button' }));
    expect(onDrill).toHaveBeenLastCalledWith({ kind: 'sales', from: '2026-12-06', to: '2026-12-06', query: '' });
    fireEvent.click(screen.getByRole('button', { name: /Star 330ml/ }));
    expect(onDrill).toHaveBeenLastCalledWith({ kind: 'sales', from: '2026-12-05', to: '2026-12-06', query: 'STAR-330' });
    fireEvent.click(screen.getByRole('button', { name: /Auntie Esi/ }));
    expect(onDrill).toHaveBeenLastCalledWith({ kind: 'customer', customerId: 'cu-1' });
  });

  it('offers nothing to open where there is nowhere to go', async () => {
    render(<GraphsTab reportAccessToken="t" />);
    await screen.findByText('Star 330ml');
    expect(screen.queryByRole('button', { name: /See these sales|Star 330ml/ })).toBeNull();
  });

  it('groups the charts, says urgency in words, and leaves out tax and delivery with no figures', async () => {
    render(<GraphsTab reportAccessToken="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stock' }));
    expect(await screen.findByText(/Order now · 20 left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Club 330ml/ }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Stock history');
    cleanup();

    render(<GraphsTab reportAccessToken="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Money' }));
    const bars = await screen.findByRole('list', { name: 'Where the money went' });
    expect(within(bars).getAllByRole('listitem')[0]).toHaveTextContent('Supplier payments');
    const totals = within(screen.getByRole('region', { name: 'Totals' }));
    expect(totals.getByText('Supplier payments')).toBeInTheDocument();
    expect(totals.getByText('GHS 300.00')).toBeInTheDocument();
    expect(totals.getByText('GHS 440.00')).toBeInTheDocument();
    expect(screen.getByText('Money out by day')).toBeInTheDocument();
    expect(screen.queryByText(/Tax/)).toBeNull();
    expect(screen.queryByText(/Delivery/)).toBeNull();
    // A series can be hidden, but not the last one.
    fireEvent.click(screen.getByRole('button', { name: 'Supplier payments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expenses' }));
    expect(screen.getByRole('button', { name: 'Expenses' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Drawings' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
  });

  it('never leaves old charts under new dates when a load fails', async () => {
    render(<GraphsTab reportAccessToken="t" />);
    await screen.findByText('Star 330ml');
    api.reportsGraphs.mockResolvedValue({ success: false, error: 'Reports are locked' });
    fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }));
    expect(await screen.findByText('Reports are locked')).toBeInTheDocument();
    expect(screen.queryByText('Star 330ml')).toBeNull();
  });

  it('averages busy hours over how often each weekday came round', () => {
    const dates = ['2026-12-05', '2026-12-06', '2026-12-12'];
    const grid = busyHourGrid([{ weekday: 6, hour: 18, numSales: 6 }, { weekday: 0, hour: 12, numSales: 4 }], dates)!;
    expect(grid.at(6, 18)).toBe(3);
    expect(grid.at(0, 12)).toBe(4);
    expect(grid.busiest).toEqual({ weekday: 0, hour: 12, sales: 4 });
    expect(grid.weekdays).toEqual([6, 0]);
    expect(busyHourGrid([], dates)).toBeNull();
  });
});

describe('What a chart opens', () => {
  it('opens Recent sales on that day and product, without voided sales, and goes back to reports', async () => {
    const onExit = vi.fn();
    render(<VoidSaleScreen onExit={onExit} backLabel="Back to reports" startWith={{ from: '2026-12-05', to: '2026-12-05', query: 'STAR-330' }} />);
    await waitFor(() => expect(api.searchSales).toHaveBeenCalled());
    expect(api.searchSales.mock.calls[0]![0]).toMatchObject({
      from: new Date(2026, 11, 5).toISOString(), to: new Date(2026, 11, 6).toISOString(), query: 'STAR-330', status: 'ACTIVE',
    });
    fireEvent.click(screen.getByRole('button', { name: /Back to reports/ }));
    expect(onExit).toHaveBeenCalled();
  });

  it('opens a customer, takes a payment there, and leaves in one step', async () => {
    const onExit = vi.fn();
    render(<CustomersScreen startWith="cu-1" backLabel="Back to reports" onExit={onExit} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Auntie Esi');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'F9' });
    expect(onExit).toHaveBeenCalled();
  });
});
