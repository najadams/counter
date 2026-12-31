// @vitest-environment jsdom
//
// Printing set to manual: Print receipt on the Sale complete panel sends the
// receipt once. And Settings → Shop → Shifts, and the notice at Open shift.

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env['COUNTER_FRIENDLY'] = '1';
  // The theme store asks for it while loading.
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});
const api = vi.hoisted(() => ({
  searchProducts: vi.fn(), topSellers: vi.fn(), activationStatus: vi.fn(), getBestPricingTier: vi.fn(),
  searchCustomers: vi.fn(), completeSale: vi.fn(), editSale: vi.fn(), reprintSaleReceipt: vi.fn(),
  shiftSettingsGet: vi.fn(), shiftSettingsSet: vi.fn(), getOpenShift: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: api, isDesktopHost: true }));
vi.mock('../src/renderer/lib/feedback', () => ({ chimeSuccess: vi.fn(), chimeWarning: vi.fn(), flashBody: vi.fn() }));
vi.mock('../src/renderer/store/paymentSettings', () => ({ useBankInUse: () => true }));

import SaleScreen from '../src/renderer/screens/SaleScreen';
import OpenShiftScreen from '../src/renderer/screens/OpenShiftScreen';
import { ShiftsTab } from '../src/renderer/screens/settings/ShiftsTab';
import { useCart, type CartLine } from '../src/renderer/store/cart';
import { useSession } from '../src/renderer/store/session';

const line: CartLine = {
  productId: 'p', sku: 'STAR', name: 'Star', unitId: null, unitName: 'UNIT', factor: 1, basePricePesewas: 800,
  unitPricePesewas: 800, appliedTierId: null, appliedTierMinQuantity: null, quantity: 3, unitsOnHand: 20, saleLineId: 'sl-1',
};
let n = 0;
beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
  for (const fn of Object.values(api)) fn.mockReset();
  api.activationStatus.mockResolvedValue({ success: true, data: { salesBlocked: false } });
  for (const fn of [api.searchProducts, api.topSellers]) fn.mockResolvedValue({ success: true, data: { products: [] } });
  api.getBestPricingTier.mockResolvedValue({ success: true, data: { tier: null } });
  api.searchCustomers.mockResolvedValue({ success: true, data: { customers: [] } });
  useCart.getState().clear();
  useSession.setState({ workerId: 'w', workerName: 'Ama', workerRole: 'COUNTER' as never, shiftId: `sh-print-${++n}` });
});
afterEach(() => { cleanup(); useCart.getState().clear(); useSession.setState({ workerId: null, workerRole: null, shiftId: null }); });

const f8 = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'F8' });

it('sends the receipt when Print receipt is pressed, one print per press', async () => {
  useCart.setState({ lines: [line] });
  api.completeSale.mockResolvedValue({ success: true, data: { saleId: 'sale-1', changePesewas: 0, printerFailed: false, printSkipped: true, receipt: null, station: 'counter' } });
  render(<SaleScreen onExit={vi.fn()} />);
  fireEvent.keyDown(window, { key: 'F4' });
  fireEvent.click(screen.getByRole('button', { name: /Complete sale/ }));
  const done = await screen.findByRole('dialog', { name: 'Sale complete' });
  expect(api.reprintSaleReceipt).not.toHaveBeenCalled();
  expect(within(done).queryByText(/did not print/)).toBeNull();

  api.reprintSaleReceipt.mockResolvedValueOnce({ success: true, data: { ok: false, error: 'Offline' } });
  const button = within(done).getByRole('button', { name: /Print receipt/ });
  fireEvent.click(button); fireEvent.click(button);
  expect(await within(done).findByText(/did not print \(Offline\)/)).toBeInTheDocument();
  expect(api.reprintSaleReceipt).toHaveBeenCalledTimes(1);

  api.reprintSaleReceipt.mockResolvedValueOnce({ success: true, data: { ok: true, printed: true } });
  f8();
  expect(await within(done).findByText('Receipt sent to the printer.')).toBeInTheDocument();
  expect(api.reprintSaleReceipt).toHaveBeenLastCalledWith('sale-1');
});

it('an edited sale prints its new receipt', async () => {
  useSession.setState({ workerRole: 'OWNER' as never });
  useCart.getState().startEditing({ saleId: 'sale-old', totalPesewas: 2400, workerName: 'Ama', paymentMethod: 'CASH', customerName: null, quantitiesOnly: false }, [line], 'WALK_IN', null);
  useCart.setState({ lines: [{ ...line, quantity: 1 }] });
  api.editSale.mockResolvedValue({ success: true, data: { originalSaleId: 'sale-old', newSaleId: 'sale-new', totalPesewas: 800, deltaPesewas: -1600, changePesewas: null, printerFailed: false, printSkipped: true, station: 'counter', cashBackPesewas: 1600, creditReducedPesewas: 0 } });
  api.reprintSaleReceipt.mockResolvedValue({ success: true, data: { ok: true, printed: true } });
  render(<SaleScreen onExit={vi.fn()} />);
  await act(async () => {});
  fireEvent.keyDown(window, { key: 'F2' });
  const save = await screen.findByRole('dialog', { name: /Save changes/ });
  fireEvent.click(within(save).getByRole('button', { name: /Save/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Print receipt/ }));
  await waitFor(() => expect(api.reprintSaleReceipt).toHaveBeenCalledWith('sale-new'));
});

it('Shifts: an owner turns it on and sets the time; others only see it', async () => {
  useSession.setState({ workerRole: 'OWNER' as never });
  api.shiftSettingsGet.mockResolvedValue({ success: true, data: { autoCloseEnabled: false, autoCloseTime: '22:00' } });
  api.shiftSettingsSet.mockImplementation(async (data: object) => ({ success: true, data }));
  const { unmount } = render(<ShiftsTab />);
  await waitFor(() => expect(screen.getByLabelText('Closing time')).toHaveValue('22:00'));
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(api.shiftSettingsSet).toHaveBeenCalledWith({ autoCloseEnabled: true, autoCloseTime: '22:00' }));
  fireEvent.change(screen.getByLabelText('Closing time'), { target: { value: '21:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save time' }));
  expect(await screen.findByText(/close after 21:30/)).toBeInTheDocument();
  unmount();
  useSession.setState({ workerRole: 'SUPERVISOR' as never });
  render(<ShiftsTab />);
  expect(await screen.findByText(/Only an owner or founder/)).toBeInTheDocument();
  expect(screen.getByLabelText('Closing time')).toBeDisabled();
});

it('Open shift says when the last shift closed without a count', async () => {
  api.getOpenShift.mockResolvedValue({ success: true, data: { open: false, closedUncountedAt: '2026-12-29T22:31:00.000Z' } });
  render(<OpenShiftScreen />);
  expect(await screen.findByText(/closed by itself on Tue 29 Dec/)).toBeInTheDocument();
});
