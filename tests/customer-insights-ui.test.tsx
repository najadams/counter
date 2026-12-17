// @vitest-environment jsdom
// Customers page → Activity, and a customer's What they buy tab.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerActivityList, CustomerActivityRow, CustomerProductInsights } from '../src/shared/types/ipc';

const api = vi.hoisted(() => ({
  customerActivityList: vi.fn(),
  customerProductInsights: vi.fn(),
  listCustomersByOutstanding: vi.fn(),
  customerAgingSummary: vi.fn(),
  debtChaseList: vi.fn(),
}));

vi.mock('../src/renderer/lib/ipc', () => ({ counter: api }));

import { CustomerActivityView } from '../src/renderer/components/CustomerActivityView';
import { CustomerBuysPanel } from '../src/renderer/components/CustomerBuysPanel';
import CustomersScreen from '../src/renderer/screens/CustomersScreen';

function row(overrides: Partial<CustomerActivityRow>): CustomerActivityRow {
  return {
    id: 'cu-1', displayName: 'Auntie Esi', businessName: 'Esi Provisions', phone: '+233244000001',
    customerType: 'WHOLESALE', visits: 12, firstPurchaseAt: '2026-08-01T10:00:00.000Z',
    lastPurchaseAt: '2026-11-01T10:00:00.000Z', daysSinceLast: 45, usualGapDays: 7,
    spend30Pesewas: 0, spendPrev30Pesewas: 120_000, lifetimeSpendPesewas: 900_000,
    customerClass: 'A', status: 'GONE_QUIET',
    ...overrides,
  };
}

const list: CustomerActivityList = {
  rows: [
    row({}),
    row({ id: 'cu-2', displayName: 'Kojo Bar', businessName: null, status: 'ACTIVE', daysSinceLast: 2, spend30Pesewas: 50_000 }),
  ],
  counts: { NEW: 0, ACTIVE: 1, SLOWING: 0, GONE_QUIET: 1, LOST: 0, NEVER: 0 },
};

const insights: CustomerProductInsights = {
  customerId: 'cu-1', days: 90, status: 'GONE_QUIET', usualGapDays: 7,
  lastPurchaseAt: '2026-11-01T10:00:00.000Z', visits: 6, spendPesewas: 240_000, averagePerVisitPesewas: 40_000,
  products: [{
    productId: 'p-star', name: 'Star 330ml', sku: 'STAR-330', quantityCanonical: 52,
    quantityDisplay: '2 CRATE + 4 UNIT', spendPesewas: 41_600, timesBought: 3,
    lastBoughtAt: '2026-11-01T10:00:00.000Z', previousSpendPesewas: 80_000,
  }],
  stoppedBuying: [{
    productId: 'p-club', name: 'Club Premium 330ml', timesBought: 5,
    lastBoughtAt: '2026-10-01T10:00:00.000Z', daysSince: 76, lifetimeSpendPesewas: 100_000,
  }],
  monthly: Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, '0')}`, spendPesewas: i === 10 ? 240_000 : 0,
  })),
};

beforeEach(() => {
  vi.clearAllMocks();
  api.customerActivityList.mockResolvedValue({ success: true, data: list });
  api.customerProductInsights.mockResolvedValue({ success: true, data: insights });
  api.listCustomersByOutstanding.mockResolvedValue({ success: true, data: { customers: [] } });
  api.debtChaseList.mockResolvedValue({ success: true, data: { rows: [], counts: { chaseToday: 0, chaseTodayPesewas: 0, promisesDueToday: 0, overdue: 0, promised: 0, owing: 0 } } });
  api.customerAgingSummary.mockResolvedValue({
    success: true,
    data: { bucket0_30: 0, bucket31_60: 0, bucket61_90: 0, bucket90_plus: 0, total: 0, blockedCount: 0, needsReviewCount: 0 },
  });
});
afterEach(() => cleanup());

describe('Customers page → Activity', () => {
  it('switches from Who owes to Activity', async () => {
    render(<CustomersScreen onExit={() => {}} />);
    expect(await screen.findByText('TOTAL OWED')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(await screen.findByText('Auntie Esi')).toBeInTheDocument();
    expect(screen.queryByText('TOTAL OWED')).not.toBeInTheDocument();
  });

  it('opens on customers who have gone quiet, and filters by status', async () => {
    render(<CustomerActivityView onOpenCustomer={() => {}} />);
    expect(await screen.findByText('Auntie Esi')).toBeInTheDocument();
    expect(screen.queryByText('Kojo Bar')).not.toBeInTheDocument();
    expect(screen.getByText('45 days ago')).toBeInTheDocument();
    expect(screen.getByText('every 7 days')).toBeInTheDocument();

    const filters = screen.getByRole('group', { name: 'Filter by activity' });
    fireEvent.click(within(filters).getByRole('button', { name: /Active/ }));
    expect(screen.getByText('Kojo Bar')).toBeInTheDocument();
    expect(screen.queryByText('Auntie Esi')).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole('button', { name: /Slowing/ }));
    expect(screen.getByText('No customers are slowing.')).toBeInTheDocument();
  });

  it('opens the customer from a row', async () => {
    const onOpen = vi.fn();
    render(<CustomerActivityView onOpenCustomer={onOpen} />);
    fireEvent.click(await screen.findByText('Auntie Esi'));
    expect(onOpen).toHaveBeenCalledWith('cu-1');
  });
});

describe('What they buy', () => {
  it('shows products in their units, what they stopped buying and monthly spend', async () => {
    render(<CustomerBuysPanel customerId="cu-1" />);
    expect(await screen.findByText('Star 330ml')).toBeInTheDocument();
    expect(api.customerProductInsights).toHaveBeenCalledWith('cu-1', 90);
    expect(screen.getByText('2 CRATE + 4 UNIT')).toBeInTheDocument();
    expect(screen.getByLabelText('less than the period before')).toBeInTheDocument();
    expect(screen.getByText('Club Premium 330ml')).toBeInTheDocument();
    expect(screen.getByText(/Bought 5 times · last 76 days ago/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem', { name: /2026:/ })).toHaveLength(12);
    expect(screen.getByText('Gone quiet')).toBeInTheDocument();
  });

  it('reloads for another period', async () => {
    render(<CustomerBuysPanel customerId="cu-1" />);
    await screen.findByText('Star 330ml');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(api.customerProductInsights).toHaveBeenLastCalledWith('cu-1', null));
  });
});
