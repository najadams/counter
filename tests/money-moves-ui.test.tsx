// @vitest-environment jsdom
//
// Money out: moving till cash to the safe or the bank, and confirming deposits.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyMovePlacesResponse, MoneyMoveRow } from '../src/shared/types/ipc';

const api = vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  return {
    moneyMovePlaces: vi.fn(), recordMoneyMove: vi.fn(), moneyOnTheWay: vi.fn(), settleMoneyMove: vi.fn(),
    recordCashDrop: vi.fn(), supplierCashPlaces: vi.fn(), recordSupplierPayment: vi.fn(),
    listSupplierStatements: vi.fn(), listSupplierPayments: vi.fn(), listSuppliersForAdmin: vi.fn(), listSupplierInvoices: vi.fn(), getExpectedCash: vi.fn(), listLoginCandidates: vi.fn(),
  } as Record<string, ReturnType<typeof vi.fn>>;
});
vi.mock('../src/renderer/lib/ipc', () => ({
  counter: new Proxy(api, { get: (target, name: string) => target[name] ?? (() => Promise.resolve({ success: false, error: 'stub' })) }),
  isDesktopHost: false,
}));

import MoneyOutScreen from '../src/renderer/screens/MoneyOutScreen';
import { SupplierPaymentsTab } from '../src/renderer/screens/settings/SupplierPaymentsTab';
import { usePaymentSettings } from '../src/renderer/store/paymentSettings';
import { useSession } from '../src/renderer/store/session';

const ok = (data: unknown) => Promise.resolve({ success: true, data });
const PLACES: MoneyMovePlacesResponse = {
  booksStarted: true,
  till: { id: 'till', name: 'Counter till', kind: 'TILL' },
  safes: [{ id: 'safe', name: 'Shop safe', kind: 'SAFE' }],
  banks: [{ id: 'bank', name: 'Primary bank', kind: 'BANK' }],
  moves: [],
  ownerCash: [],
};
const MOVE: MoneyMoveRow = {
  id: 'm1', fromName: 'Counter till', toName: 'Primary bank', amountPesewas: 80_000, feePesewas: 0,
  occurredAt: '2027-01-01T10:00:00.000Z', carriedBy: 'Kofi', reference: null, notes: null,
  status: 'ON_THE_WAY', movedBy: 'sup', movedByName: 'Esi',
};

beforeEach(() => {
  vi.clearAllMocks();
  usePaymentSettings.setState({ bankInUse: true, loaded: true });
  useSession.setState({ workerId: 'w1', workerName: 'Ama', workerRole: 'OWNER', shiftId: 's1' });
  api['moneyMovePlaces']!.mockImplementation(() => ok(PLACES));
  api['moneyOnTheWay']!.mockImplementation(() => ok({ moves: [] }));
  api['recordMoneyMove']!.mockImplementation(() => ok({ transferId: 'm1', status: 'ON_THE_WAY', expectedCashPesewas: 0 }));
  api['settleMoneyMove']!.mockImplementation(() => ok({ missingPesewas: 0 }));
  api['getExpectedCash']!.mockImplementation(() => ok({ expectedCashPesewas: 100_000 }));
  api['listLoginCandidates']!.mockImplementation(() => ok({ workers: [{ id: 'sup', fullName: 'Esi', role: 'SUPERVISOR' }] }));
});
afterEach(cleanup);

async function openCashOut() {
  render(<MoneyOutScreen shiftId="s1" onExit={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Drawings/ }));
  await waitFor(() => expect(api['moneyMovePlaces']).toHaveBeenCalled());
}
async function approve() {
  const pin = within(await screen.findByRole('dialog', { name: 'Supervisor approval' }));
  fireEvent.change(await pin.findByLabelText('Supervisor PIN'), { target: { value: '9999' } });
  fireEvent.click(pin.getByRole('button', { name: 'Approve' }));
}

describe('Expenses', () => {
  it('records GHS 50 without a receipt photo', async () => {
    api['recordExpense'] = vi.fn(() => ok({ expenseId: 'e1' }));
    render(<MoneyOutScreen shiftId="s1" onExit={vi.fn()} />);
    expect(screen.getByText('Receipt photo (optional)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: /^Record/ }));
    await waitFor(() => expect(api['recordExpense']).toHaveBeenCalledWith(expect.objectContaining({ amountPesewas: 5000, photoBase64: null })));
  });
});

describe('Cash moved out', () => {
  it('asks where it is going and who is taking it to the bank', async () => {
    await openCashOut();
    fireEvent.change(screen.getByLabelText(/Category/), { target: { value: 'GENERIC_DROP' } });
    fireEvent.change(await screen.findByLabelText('Where is it going?'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText('Who is taking it to the bank?'), { target: { value: 'Kofi' } });
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '800' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get supervisor approval' }));
    await approve();
    expect(await screen.findByText(/on the way until someone confirms/)).toBeInTheDocument();
    expect(api['recordMoneyMove']).toHaveBeenCalledWith({
      toFinancialAccountId: 'bank', amountPesewas: 80_000, carriedBy: 'Kofi', notes: null,
      supervisorWorkerId: 'sup', supervisorPin: '9999',
    });
    expect(api['recordCashDrop']).not.toHaveBeenCalled();
  });

  it('stays a plain cash drop until the books are started', async () => {
    api['moneyMovePlaces']!.mockImplementation(() => ok({ booksStarted: false, till: null, safes: [], banks: [], moves: [] }));
    await openCashOut();
    fireEvent.change(screen.getByLabelText(/Category/), { target: { value: 'GENERIC_DROP' } });
    expect(screen.queryByLabelText('Where is it going?')).toBeNull();
    expect(screen.getByLabelText('Recipient')).toBeInTheDocument();
  });
});

describe('Money on the way to the bank', () => {
  beforeEach(() => { api['moneyOnTheWay']!.mockImplementation(() => ok({ moves: [MOVE] })); });
  const open = async () => {
    render(<MoneyOutScreen shiftId="s1" onExit={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm deposit' }));
    return within(await screen.findByRole('dialog'));
  };

  it('is confirmed with the slip number', async () => {
    const dialog = await open();
    const confirm = dialog.getByRole('button', { name: 'Confirm deposit' });
    expect(confirm).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Deposit slip number'), { target: { value: '00871' } });
    fireEvent.click(confirm);
    api['moneyOnTheWay']!.mockImplementation(() => ok({ moves: [] }));
    await approve();
    expect(await screen.findByText('GHS 800.00 is now in Primary bank.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/nobody has confirmed/)).toBeNull());
    expect(api['settleMoneyMove']).toHaveBeenCalledWith(expect.objectContaining({
      transferId: 'm1', outcome: 'DEPOSITED', arrivedPesewas: 80_000, reference: '00871',
    }));
  });

  it('says what is missing, and can come back to the safe', async () => {
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText('Deposit slip number'), { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText(/Amount on the deposit slip/), { target: { value: '750' } });
    expect(dialog.getByText(/GHS 50.00 is missing/)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Confirm deposit' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: 'It came back' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Record it back' }));
    await approve();
    await waitFor(() => expect(api['settleMoneyMove']).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'RETURNED', returnedToFinancialAccountId: 'safe', arrivedPesewas: undefined,
    })));
  });

  it('is not shown to a cashier', async () => {
    useSession.setState({ workerRole: 'CASHIER' });
    await openCashOut();
    expect(screen.queryByText('Money on the way to the bank')).toBeNull();
  });
});

describe('cash an owner paid from the till', () => {
  it('shows the cashier why the drawer should hold less, without names', async () => {
    api['moneyMovePlaces']!.mockImplementation(() => ok({ ...PLACES, ownerCash: [
      { id: 'a', amountPesewas: -7_000, sourceType: 'SUPPLIER_PAYMENT', occurredAt: '2027-01-02T10:00:00.000Z' },
      { id: 'b', amountPesewas: 5_000, sourceType: 'OWNER_CONTRIBUTION', occurredAt: '2027-01-02T11:00:00.000Z' },
    ] }));
    await openCashOut();
    expect(await screen.findByText('Paid to a supplier')).toBeInTheDocument();
    expect(screen.getByText('Cash put in by the owner')).toBeInTheDocument();
    expect(screen.getByText(/^\+.*50\.00/)).toBeInTheDocument();
  });
});

describe('Record supplier payment', () => {
  async function openForm(places: unknown) {
    api['listSupplierStatements']!.mockImplementation(() => ok({ rows: [] }));
    api['listSupplierPayments']!.mockImplementation(() => ok({ payments: [], total: 0 }));
    api['listSupplierInvoices']!.mockImplementation(() => ok({ invoices: [] }));
    api['listSuppliersForAdmin']!.mockImplementation(() => ok({ suppliers: [{ id: 'sup1', name: 'Kasapreko', active: true }] }));
    api['supplierCashPlaces']!.mockImplementation(() => ok(places));
    api['recordSupplierPayment']!.mockImplementation(() => ok({ paymentId: 'p' }));
    render(<SupplierPaymentsTab />);
    await waitFor(() => expect(screen.queryByText(/No payments recorded/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '+ Record payment' }));
    fireEvent.change(await screen.findByPlaceholderText('0.00'), { target: { value: '70' } });
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));

  it('will not save cash until it knows where the cash came from', async () => {
    await openForm({ booksStarted: true, places: [
      { financialAccountId: 'till', shiftId: null, label: "Counter till (Kofi's shift)" },
      { financialAccountId: 'safe', shiftId: null, label: 'Shop safe' },
    ] });
    const from = await screen.findByLabelText('Where did the cash come from?');
    expect(within(from).queryByText('Not from a till')).toBeNull();
    save();
    expect(await screen.findByText('Choose where the cash came from.')).toBeInTheDocument();
    expect(api['recordSupplierPayment']).not.toHaveBeenCalled();
    fireEvent.change(from, { target: { value: '1' } });
    save();
    await waitFor(() => expect(api['recordSupplierPayment']).toHaveBeenCalledWith(
      expect.objectContaining({ amountPesewas: 7_000, cashFromAccountId: 'safe', cashFromShiftId: null })));
  });

  it('before the books start, offers the open drawers or none', async () => {
    await openForm({ booksStarted: false, places: [{ financialAccountId: null, shiftId: 's1', label: "The till (Kofi's shift)" }] });
    fireEvent.change(await screen.findByLabelText('Where did the cash come from?'), { target: { value: 'other' } });
    save();
    await waitFor(() => expect(api['recordSupplierPayment']).toHaveBeenCalledWith(
      expect.objectContaining({ cashFromAccountId: null, cashFromShiftId: null })));
  });

  it('asks nothing for MoMo', async () => {
    await openForm({ booksStarted: true, places: [{ financialAccountId: 'till', shiftId: null, label: 'Counter till' }] });
    await screen.findByLabelText('Where did the cash come from?');
    fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'MOMO_MTN' } });
    expect(screen.queryByLabelText('Where did the cash come from?')).toBeNull();
  });
});
