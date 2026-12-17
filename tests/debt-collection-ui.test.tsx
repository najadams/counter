// @vitest-environment jsdom
// Customers page → To chase, the nudge above Who owes, and the reminder dialog
// on the shop PC (main opens WhatsApp) and on a phone (a real link).

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DebtChaseList, DebtChaseRow, DebtReminderPreview } from '../src/shared/types/ipc';

const api = vi.hoisted(() => ({
  debtChaseList: vi.fn(),
  debtReminderPreview: vi.fn(),
  debtReminderSend: vi.fn(),
  debtCollectionGet: vi.fn(),
  debtFollowupRecord: vi.fn(),
  listCustomersByOutstanding: vi.fn(),
  customerAgingSummary: vi.fn(),
  customerActivityList: vi.fn(),
  debtReminderTemplateGet: vi.fn(),
  debtReminderTemplateSet: vi.fn(),
  paymentSettingsGet: vi.fn(),
  paymentSettingsSet: vi.fn(),
}));

vi.mock('../src/renderer/lib/ipc', () => ({ counter: api }));

import { DebtChaseView } from '../src/renderer/components/DebtChaseView';
import { DebtReminderDialog } from '../src/renderer/components/DebtReminderDialog';
import CustomersScreen from '../src/renderer/screens/CustomersScreen';
import { PaymentsTab } from '../src/renderer/screens/settings/PaymentsTab';
import { useSession } from '../src/renderer/store/session';

const today = new Date().toISOString().slice(0, 10);

function row(o: Partial<DebtChaseRow>): DebtChaseRow {
  return {
    customerId: 'cu-esi', customerName: 'Auntie Esi', businessName: 'Esi Provisions', phone: '+233244000001',
    owedPesewas: 124_000, overduePesewas: 124_000, openSales: 2, oldestDaysOverdue: 40, worstStatus: 'OVERDUE',
    openPromise: null, lastFollowUpAt: null, lastFollowUpOutcome: null, nextFollowUpAt: null,
    reason: 'OVERDUE', chaseToday: true, ...o,
  };
}

const list: DebtChaseList = {
  rows: [
    row({ customerId: 'cu-kojo', customerName: 'Kojo Bar', businessName: null, owedPesewas: 5_000, overduePesewas: 5_000,
      oldestDaysOverdue: 2, reason: 'PROMISE_DUE', openPromise: { id: 'p1', promisedAmountPesewas: 5_000, promiseDueDate: today } }),
    row({}),
    row({ customerId: 'cu-yaw', customerName: 'Yaw Store', reason: 'WAITING', chaseToday: false,
      openPromise: { id: 'p2', promisedAmountPesewas: 10_000, promiseDueDate: '2099-01-05' } }),
    row({ customerId: 'cu-new', customerName: 'New Spot', reason: 'NOT_DUE', chaseToday: false, oldestDaysOverdue: null, overduePesewas: 0 }),
  ],
  counts: { chaseToday: 2, chaseTodayPesewas: 129_000, promisesDueToday: 1, overdue: 3, promised: 2, owing: 4 },
};

const preview: DebtReminderPreview = {
  customerId: 'cu-esi', customerName: 'Auntie Esi', phone: '+233244000001',
  message: 'Hello Auntie Esi, this is Osu Drinks. Your balance with us is GHS 1,240.00 (40 days overdue).',
  whatsappUrl: 'https://wa.me/233244000001?text=Hello', smsUrl: 'sms:+233244000001?body=Hello',
  canOpenOnHost: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.debtChaseList.mockResolvedValue({ success: true, data: list });
  api.debtReminderPreview.mockResolvedValue({ success: true, data: preview });
  api.debtReminderSend.mockResolvedValue({ success: true, data: { followupId: 'f1', opened: true, nextFollowUpAt: '2026-12-19' } });
  api.listCustomersByOutstanding.mockResolvedValue({ success: true, data: { customers: [] } });
  api.customerAgingSummary.mockResolvedValue({
    success: true, data: { bucket0_30: 0, bucket31_60: 0, bucket61_90: 0, bucket90_plus: 0, total: 0, blockedCount: 0, needsReviewCount: 0 },
  });
});
afterEach(() => cleanup());

describe('To chase', () => {
  it("opens on today's list, in the order to chase, and filters", async () => {
    render(<DebtChaseView onOpenCustomer={() => {}} onTakePayment={() => {}} />);
    expect(await screen.findByText('Kojo Bar')).toBeInTheDocument();
    const names = screen.getAllByRole('button', { name: /Kojo Bar|Auntie Esi|Yaw Store|New Spot/ }).map((b) => b.textContent);
    expect(names).toEqual(['Kojo Bar', 'Auntie Esi']);
    expect(screen.getByText('Promised today')).toBeInTheDocument();
    expect(screen.getByText('50.00 promised for today')).toBeInTheDocument();

    const filters = screen.getByRole('group', { name: 'Who to show' });
    fireEvent.click(within(filters).getByRole('button', { name: /Promised to pay/ }));
    expect(screen.getByText('Yaw Store')).toBeInTheDocument();
    expect(screen.getByText(/promised (5 Jan|Jan 5)/)).toBeInTheDocument();
    expect(screen.queryByText('Auntie Esi')).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole('button', { name: /Everyone who owes/ }));
    expect(screen.getByText('New Spot')).toBeInTheDocument();
    expect(screen.getByText('not yet due')).toBeInTheDocument();
  });

  it('opens a customer, takes a payment and reminds from the row', async () => {
    const onOpen = vi.fn();
    const onPay = vi.fn();
    render(<DebtChaseView onOpenCustomer={onOpen} onTakePayment={onPay} />);
    fireEvent.click(await screen.findByText('Auntie Esi'));
    expect(onOpen).toHaveBeenCalledWith('cu-esi');

    const esiRow = screen.getByText('Auntie Esi').closest('tr')!;
    fireEvent.click(within(esiRow).getByRole('button', { name: 'Take payment' }));
    expect(onPay).toHaveBeenCalledWith({ customerId: 'cu-esi', displayName: 'Auntie Esi' });

    fireEvent.click(within(esiRow).getByRole('button', { name: 'Remind' }));
    expect(await screen.findByLabelText('Reminder message')).toHaveTextContent('40 days overdue');
    fireEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));
    await waitFor(() => expect(api.debtReminderSend).toHaveBeenCalledWith('cu-esi', 'WHATSAPP'));
    expect(await screen.findByText(/WhatsApp is open with the message/)).toBeInTheDocument();
    expect(api.debtChaseList).toHaveBeenCalledTimes(2);
  });
});

describe('reminder on a phone', () => {
  it('gives real WhatsApp and SMS links, and records the reminder when one is followed', async () => {
    api.debtReminderPreview.mockResolvedValue({ success: true, data: { ...preview, canOpenOnHost: false } });
    api.debtReminderSend.mockResolvedValue({ success: true, data: { followupId: 'f1', opened: false, nextFollowUpAt: '2026-12-19' } });
    const onSent = vi.fn();
    render(<DebtReminderDialog customerId="cu-esi" onClose={() => {}} onSent={onSent} />);
    const wa = await screen.findByRole('link', { name: /Open WhatsApp/ });
    expect(wa).toHaveAttribute('href', preview.whatsappUrl);
    expect(screen.getByRole('link', { name: /Send SMS/ })).toHaveAttribute('href', preview.smsUrl);
    fireEvent.click(screen.getByRole('link', { name: /Send SMS/ }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('Reminder recorded. Next follow-up 2026-12-19.'));
    expect(api.debtReminderSend).toHaveBeenCalledWith('cu-esi', 'SMS');
  });
});

describe('Customers page', () => {
  it('says who to chase above Who owes, and opens To chase', async () => {
    render(<CustomersScreen onExit={() => {}} />);
    const nudge = await screen.findByRole('button', { name: /2 customers to chase today/ });
    expect(nudge).toHaveTextContent('GHS 1,290.00');
    expect(nudge).toHaveTextContent('1 promise due today');
    fireEvent.click(nudge);
    expect(await screen.findByRole('group', { name: 'Who to show' })).toBeInTheDocument();
  });

  it('shows no nudge when nobody needs chasing', async () => {
    api.debtChaseList.mockResolvedValue({ success: true, data: { rows: [], counts: { ...list.counts, chaseToday: 0, promisesDueToday: 0 } } });
    render(<CustomersScreen onExit={() => {}} />);
    await screen.findByText('TOTAL OWED');
    await waitFor(() => expect(api.debtChaseList).toHaveBeenCalled());
    expect(screen.queryByText(/to chase today/)).not.toBeInTheDocument();
  });
});

describe('Settings → Payments → Reminder message', () => {
  const STANDARD = 'Hello {name}, this is {shop}.';
  beforeEach(() => {
    api.paymentSettingsGet.mockResolvedValue({ success: true, data: { bankInUse: true } });
    api.debtReminderTemplateGet.mockResolvedValue({ success: true, data: { template: STANDARD, defaultTemplate: STANDARD } });
  });

  it('lets the owner reword it', async () => {
    useSession.setState({ workerRole: 'OWNER' });
    api.debtReminderTemplateSet.mockResolvedValue({ success: true, data: { template: 'Hi {name}, pay GHS {owed}', defaultTemplate: STANDARD } });
    render(<PaymentsTab />);
    const box = await screen.findByLabelText('Reminder message');
    await waitFor(() => expect(box).toHaveValue(STANDARD));
    fireEvent.change(box, { target: { value: 'Hi {name}, pay GHS {owed}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save message' }));
    await waitFor(() => expect(api.debtReminderTemplateSet).toHaveBeenCalledWith('Hi {name}, pay GHS {owed}'));
    expect(await screen.findByText('Reminder message saved.')).toBeInTheDocument();
  });

  it('is read-only for a cashier', async () => {
    useSession.setState({ workerRole: 'CASHIER' });
    render(<PaymentsTab />);
    const box = await screen.findByLabelText('Reminder message');
    await waitFor(() => expect(box).toHaveValue(STANDARD));
    expect(box).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save message' })).not.toBeInTheDocument();
  });
});
