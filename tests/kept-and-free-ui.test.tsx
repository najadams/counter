// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ManagementIncomeStatementResponse, ManagementKeptAndFree, ManagementObligationsResponse, ManagementPositionResponse,
} from '../src/shared/types/ipc';

const api = vi.hoisted(() => ({
  paymentSettingsGet: vi.fn(),
  paymentSettingsSet: vi.fn(),
  debtReminderTemplateGet: vi.fn(),
  debtReminderTemplateSet: vi.fn(),
}));

vi.mock('../src/renderer/lib/ipc', () => ({ counter: api }));

import { KeptCard, MoneySummary, ProfitCard, SpendCard } from '../src/renderer/screens/reports/MoneySummary';
import { SplitPaymentModal } from '../src/renderer/components/SplitPaymentModal';
import { PaymentsTab } from '../src/renderer/screens/settings/PaymentsTab';
import { usePaymentSettings } from '../src/renderer/store/paymentSettings';
import { useSession } from '../src/renderer/store/session';

function keptAndFree(overrides: Partial<ManagementKeptAndFree> = {}): ManagementKeptAndFree {
  return {
    cutoverDate: '2026-09-01',
    profitSinceCutoverPesewas: 500_000, ownerDrawingsPesewas: 120_000, profitKeptPesewas: 380_000,
    cashOnHandPesewas: 900_000, notCountedRecentlyPesewas: 40_000,
    cashAccounts: [
      { code: 'CASH_TILL_DEFAULT', label: 'Counter till', amountPesewas: 40_000, note: 'Not counted recently' },
      { code: 'CASH_MOMO_MTN', label: 'MTN MoMo', amountPesewas: 860_000, note: null },
    ],
    overdueBillsPesewas: 10_000, dueNext7DaysPesewas: 50_000, dueNext30DaysPesewas: 200_000,
    undatedBillsPesewas: 5_000, taxOwedPesewas: 0,
    freeCashAfter7DaysPesewas: 835_000, freeCashAfter30DaysPesewas: 685_000,
    bankInUse: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.paymentSettingsGet.mockResolvedValue({ success: true, data: { bankInUse: true } });
  api.debtReminderTemplateGet.mockResolvedValue({ success: true, data: { template: 'Hello {name}', defaultTemplate: 'Hello {name}' } });
  usePaymentSettings.setState({ bankInUse: true, loaded: false });
  useSession.setState({ workerId: 'owner-1', workerName: 'Ama Owner', workerRole: 'OWNER' });
});
afterEach(() => cleanup());

const quality = { status: 'PROVISIONAL' as const, cutoverDate: '2026-09-01', issues: [] };

/** 10 hammers for 150 that cost 100, and 20 of transport. */
function profit(overrides: Partial<ManagementIncomeStatementResponse['accrual']> = {}): ManagementIncomeStatementResponse {
  return {
    generatedAt: '', fromDate: '2026-09-01', toDate: '2026-09-03', locationId: 'loc', basis: 'ACCRUAL',
    legacyEstimate: false, dataQuality: quality,
    accrual: {
      netSalesPesewas: 15_000, cogsPesewas: 10_000, grossProfitPesewas: 5_000, grossMarginBps: 3333,
      otherOperatingIncomePesewas: 0, operatingExpensesPesewas: 2_000, inventoryLossesPesewas: 0,
      operatingProfitPesewas: 3_000, depreciationPesewas: 0, financeCostsPesewas: 0,
      profitBeforeIncomeTaxPesewas: 3_000, incomeTaxExpensePesewas: 0, netManagementProfitPesewas: 3_000,
      comparisonNetManagementProfitPesewas: 0, changePct: null,
      operatingExpenseLines: [{ code: 'EXP_TRANSPORT', label: 'Transport expense', amountPesewas: 2_000 }],
      inventoryLossLines: [], ...overrides,
    },
    cash: {
      customerCashReceivedPesewas: 15_000, inventoryCashPaidPesewas: 0, operatingExpensesPaidPesewas: 2_000,
      taxPaidPesewas: 0, cashOperatingSurplusPesewas: 13_000, accrualToCashDifferencePesewas: 10_000, reconciliationLines: [],
    },
  };
}

const position: ManagementPositionResponse = {
  generatedAt: '', asOfDate: '2026-09-03', locationId: 'loc', legacyEstimate: false, dataQuality: quality,
  assets: {
    totalPesewas: 260_000, currentPesewas: 260_000,
    lines: [
      { code: 'CASH_TILL_DEFAULT', label: 'Counter till', amountPesewas: 22_000 },
      { code: 'CASH_SAFE_DEFAULT', label: 'Shop safe', amountPesewas: 80_000 },
      { code: 'INVENTORY', label: 'Inventory', amountPesewas: 143_000 },
      { code: 'AR', label: 'Customer receivables', amountPesewas: 15_000 },
    ],
  },
  liabilities: {
    totalPesewas: 60_000, currentPesewas: 60_000, nonCurrentPesewas: 0,
    lines: [{ code: 'AP_TRADE', label: 'Supplier payables', amountPesewas: 60_000 }],
  },
  equity: { totalPesewas: 200_000, lines: [{ code: 'OPENING_EQUITY', label: 'Opening balance equity', amountPesewas: 200_000 }] },
  workingCapitalPesewas: 200_000, currentRatioBps: null, equationDifferencePesewas: 0, integrityOk: true, keptAndFree: null,
  waitingVoids: { count: 0, totalPesewas: 0 },
};

const obligations: ManagementObligationsResponse = {
  generatedAt: '', asOfDate: '2026-09-03', locationId: 'loc', dataQuality: quality,
  rows: [{
    id: 'o1', obligationType: 'SUPPLIER_INVOICE', creditorName: 'Kofi Supplies', sourceType: 'SUPPLIER_INVOICE', sourceId: 'i1',
    issueDate: '2026-09-01', dueDate: '2026-09-28', principalPesewas: 60_000, interestPesewas: 0, paidPesewas: 0,
    outstandingPesewas: 60_000, status: 'OPEN', disputed: false, bucket: 'DUE_8_30', daysUntilDue: 25,
  }],
  buckets: [], totalOutstandingPesewas: 60_000, overduePesewas: 0, dueNext7DaysPesewas: 0, dueNext30DaysPesewas: 60_000,
  availableReconciledCashPesewas: 102_000, cashCoverageBps: null, projectedCoverageBps: null,
};

/** The figure beside a label, as the page shows it. */
function beside(label: string): string | null {
  return screen.getByText(label).closest('dt')!.nextElementSibling!.textContent;
}

describe('the owner\'s money in plain words', () => {
  it('shows what is safe to spend as a sum that adds up, and where the money is', () => {
    render(<SpendCard data={keptAndFree()} />);
    expect(screen.getByText('GHS 6,850.00 is safe to spend. The rest is needed for bills in the next 30 days.')).toBeInTheDocument();
    expect(beside('Money you have now')).toBe('GHS 9,000.00');
    expect(beside('Late bills')).toBe('− GHS 100.00');
    expect(beside('Bills with no date')).toBe('− GHS 50.00');
    expect(beside('Bills to pay in the next 30 days')).toBe('− GHS 2,000.00');
    expect(beside('Safe to spend')).toBe('GHS 6,850.00');
    expect(screen.queryByText('Tax to pay')).not.toBeInTheDocument();
    expect(screen.getByText(/GHS 400.00 of this hasn't been counted recently/)).toBeInTheDocument();
    expect(screen.getByText('MTN MoMo')).toBeInTheDocument();
  });

  it('says plainly when the bills are more than the money, and when the shop has gone down', () => {
    render(<SpendCard data={keptAndFree({ freeCashAfter30DaysPesewas: -25_000 })} />);
    expect(screen.getByText('Nothing is safe to spend. The bills coming are GHS 250.00 more than the money you have.')).toBeInTheDocument();
    render(<KeptCard data={keptAndFree({ profitKeptPesewas: -223_200 })} />);
    expect(screen.getByText(/The shop has gone down by GHS 2,232.00 since 1 Sep 2026/)).toBeInTheDocument();
  });

  it('points to Start the books before the money is known', () => {
    const onStartBooks = vi.fn();
    render(<SpendCard data={null} onStartBooks={onStartBooks} />);
    expect(screen.getByText(/Shown once the shop's books have started/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start the books' }));
    expect(onStartBooks).toHaveBeenCalledOnce();
  });

  it('works out the profit line by line, and compares only when there is something to compare', () => {
    const { rerender } = render(<ProfitCard data={profit()} />);
    expect(screen.getByText('You made GHS 30.00 profit from 1 Sep 2026 to 3 Sep 2026.')).toBeInTheDocument();
    expect(beside('Sales')).toBe('GHS 150.00');
    expect(beside('What those goods cost you')).toBe('− GHS 100.00');
    expect(beside('Left from sales')).toBe('GHS 50.00');
    expect(beside('Running costs')).toBe('− GHS 20.00');
    expect(beside('Profit')).toBe('GHS 30.00');

    rerender(<ProfitCard data={profit({ comparisonNetManagementProfitPesewas: 5_000 })} />);
    expect(screen.getByText(/That is GHS 20.00 worse than the same number of days before/)).toBeInTheDocument();

    rerender(<ProfitCard data={profit({ netManagementProfitPesewas: -1_000 })} />);
    expect(screen.getByText(/You lost GHS 10.00/)).toBeInTheDocument();
    expect(beside('Loss')).toBe('− GHS 10.00');
  });

  it('names each cost and opens what is behind it on the full profit page', () => {
    const opened = vi.fn();
    render(<ProfitCard data={profit()} source={(code) => () => opened(code)} />);
    expect(beside('Transport')).toContain('− GHS 20.00');
    fireEvent.click(screen.getByRole('button', { name: 'See entries for Transport' }));
    expect(opened).toHaveBeenCalledWith('EXP_TRANSPORT');
  });

  it('says when sales in the figures are waiting to be cancelled, and nothing when none are', () => {
    const page = (waitingVoids: ManagementPositionResponse['waitingVoids']) => (
      <MoneySummary profit={profit()} position={{ ...position, waitingVoids }} obligations={obligations} />
    );
    const { rerender } = render(page({ count: 0, totalPesewas: 0 }));
    expect(screen.queryByText(/waiting to be cancelled/)).toBeNull();
    rerender(page({ count: 1, totalPesewas: 15_000 }));
    expect(screen.getByRole('status')).toHaveTextContent('1 sale worth GHS 150.00 is waiting to be cancelled. It still counts');
    rerender(page({ count: 2, totalPesewas: 19_000 }));
    expect(screen.getByRole('status')).toHaveTextContent('2 sales worth GHS 190.00 are waiting to be cancelled. They still count');
  });

  it('puts the whole page in words a shop owner uses', () => {
    const onOpenBills = vi.fn();
    const { container } = render(
      <MoneySummary profit={profit()} position={{ ...position, keptAndFree: keptAndFree() }} obligations={obligations} onOpenBills={onOpenBills} />,
    );
    expect(beside('Money you have')).toBe('GHS 1,020.00');
    expect(beside('You owe suppliers')).toBe('− GHS 600.00');
    expect(beside('Your stake in the shop')).toBe('GHS 2,000.00');
    expect(screen.getByText('You owe GHS 600.00 in all. Nothing is late.')).toBeInTheDocument();
    expect(screen.getByText(/First to pay: Kofi Supplies, GHS 600.00, by 28 Sep 2026/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See and pay bills' }));
    expect(onOpenBills).toHaveBeenCalledOnce();
    expect(container.textContent).not.toMatch(
      /equity|COGS|accrual|receivable|payable|liabilit|assets|reconcil|surplus|working capital|obligation|operating|cutover/i,
    );
  });
});

describe('bank in use', () => {
  function renderSplit() {
    return render(
      <SplitPaymentModal totalPesewas={1000} hasCustomer={false}
        onCancel={() => undefined} onConfirm={() => undefined} />,
    );
  }

  it('offers Bank transfer at checkout while the shop banks', async () => {
    renderSplit();
    await waitFor(() => expect(api.paymentSettingsGet).toHaveBeenCalled());
    expect(screen.getAllByRole('option', { name: 'Bank transfer' }).length).toBeGreaterThan(0);
  });

  it('hides Bank transfer at checkout once the owner says the shop does not bank', async () => {
    api.paymentSettingsGet.mockResolvedValue({ success: true, data: { bankInUse: false } });
    renderSplit();
    await waitFor(() => expect(screen.queryAllByRole('option', { name: 'Bank transfer' })).toHaveLength(0));
    expect(screen.getAllByRole('option', { name: 'Cash' }).length).toBeGreaterThan(0);
  });

  it('lets the owner switch the bank off in Settings', async () => {
    api.paymentSettingsSet.mockResolvedValue({ success: true, data: { bankInUse: false } });
    render(<PaymentsTab />);
    const box = screen.getByRole('checkbox', { name: /pays and gets paid through a bank/ });
    await waitFor(() => expect(box).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(box);
    await waitFor(() => expect(api.paymentSettingsSet).toHaveBeenCalledWith({ bankInUse: false }));
    expect(await screen.findByText('Bank transfer is now hidden.')).toBeInTheDocument();
    expect(usePaymentSettings.getState().bankInUse).toBe(false);
  });

  it('shows the switch read-only to a cashier', () => {
    useSession.setState({ workerRole: 'CASHIER' });
    render(<PaymentsTab />);
    expect(screen.getByRole('checkbox', { name: /pays and gets paid through a bank/ }))
      .toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Only an owner or founder can change this.')).toBeInTheDocument();
  });
});
