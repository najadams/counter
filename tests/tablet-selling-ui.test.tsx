// @vitest-environment jsdom
//
// Selling on a tablet (useIsTablet): no pop-up keyboard, number pads for
// quantity and money, a paired scanner that types into search, and the
// discount/restock boxes folded away until they matter.

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env['COUNTER_FRIENDLY'] = '1'; });

const counterMock = vi.hoisted(() => ({
  searchProducts: vi.fn(), topSellers: vi.fn(), activationStatus: vi.fn(),
  getBestPricingTier: vi.fn(), completeSale: vi.fn(), searchCustomers: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: false }));
vi.mock('../src/renderer/lib/feedback', () => ({ chimeSuccess: vi.fn(), chimeWarning: vi.fn(), flashBody: vi.fn() }));

import SaleScreen from '../src/renderer/screens/SaleScreen';
import { markTouchDevice } from '../src/renderer/hooks/useIsTouch';
import { useCart } from '../src/renderer/store/cart';
import { useSession } from '../src/renderer/store/session';

const ok = (data: unknown) => ({ success: true, data });

/** What the device reports: touch or mouse, and its screen in CSS pixels. */
function device({ touch, width, height }: { touch: boolean; width: number; height: number }) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('coarse') ? touch : query.includes('min-width: 520px') ? width >= 520 : false,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'screen', { configurable: true, value: { width, height } });
}

beforeEach(() => {
  window.localStorage.clear();
  device({ touch: true, width: 810, height: 1080 });
  for (const fn of Object.values(counterMock)) fn.mockReset();
  counterMock.activationStatus.mockResolvedValue(ok({ salesBlocked: false }));
  counterMock.searchProducts.mockResolvedValue(ok({ products: [] }));
  counterMock.topSellers.mockResolvedValue(ok({ products: [] }));
  counterMock.getBestPricingTier.mockResolvedValue(ok({ tier: null }));
  counterMock.searchCustomers.mockResolvedValue(ok({ customers: [] }));
  useSession.setState({ shiftId: 'shift-1', workerName: 'Ama', workerRole: 'CASHIER' });
  useCart.getState().clear();
  useCart.getState().addLine({
    productId: 'p1', sku: 'COKE', name: 'Coca-Cola 350ml', unitPricePesewas: 800,
    unitsOnHand: 40, unitId: null, unitName: 'BOTTLE', factor: 1, quantity: 2,
  });
});
afterEach(() => { cleanup(); useCart.getState().clear(); });

const search = () => screen.getByRole('textbox', { name: /^Find a/ });

describe('selling on a tablet', () => {
  it('marks touch devices, so key names hide there and stay on a PC', () => {
    markTouchDevice();
    expect(document.documentElement).toHaveAttribute('data-touch');
    device({ touch: false, width: 1366, height: 768 });
    markTouchDevice();
    expect(document.documentElement).not.toHaveAttribute('data-touch');
  });

  it('leaves search unfocused so no keyboard pops up, and lists more to browse', async () => {
    render(<SaleScreen onExit={vi.fn()} />);
    expect(search()).not.toHaveFocus();
    await waitFor(() => expect(counterMock.searchProducts).toHaveBeenCalledWith('', 'WALK_IN', 60));
  });

  it('sends a paired scanner to search from anywhere, replacing the last scan', () => {
    render(<SaleScreen onExit={vi.fn()} />);
    const box = search() as HTMLInputElement;
    fireEvent.change(box, { target: { value: '111111' } });
    fireEvent.keyDown(document.body, { key: '5' });
    expect(box).toHaveFocus();
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 6]);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box).not.toHaveFocus();
  });

  it('does not send typing to search while a dialog is open', async () => {
    render(<SaleScreen onExit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Take payment/ }));
    await screen.findByRole('dialog', { name: 'Take payment' });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    fireEvent.keyDown(document.body, { key: '5' });
    expect(screen.getByRole('textbox', { name: /^Find a/, hidden: true })).not.toHaveFocus();
  });

  it('sets a quantity from the number pad; Cancel keeps the old one', () => {
    render(<SaleScreen onExit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'How many Coca-Cola 350ml, now 2' }));
    let pad = screen.getByRole('group', { name: 'Quantity number pad' });
    fireEvent.click(within(pad).getByRole('button', { name: '1' }));
    fireEvent.click(within(pad).getByRole('button', { name: '2' }));
    fireEvent.click(within(pad).getByRole('button', { name: 'Done' }));
    expect(useCart.getState().lines[0]!.quantity).toBe(12);

    fireEvent.click(screen.getByRole('button', { name: 'How many Coca-Cola 350ml, now 12' }));
    pad = screen.getByRole('group', { name: 'Quantity number pad' });
    fireEvent.click(within(pad).getByRole('button', { name: '0' }));
    expect(within(pad).getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(useCart.getState().lines[0]!.quantity).toBe(12);
  });

  it('takes a note amount in one tap and keeps the tablet keyboard away', async () => {
    counterMock.completeSale.mockResolvedValue(ok({ saleId: 'sale-1', changePesewas: 400, printerFailed: false, receipt: null, station: 'counter' }));
    render(<SaleScreen onExit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Take payment/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
    expect(within(dialog).getByLabelText('Money received')).toHaveAttribute('inputmode', 'none');
    fireEvent.click(within(dialog).getByRole('button', { name: '20.00' }));
    expect(within(dialog).getByText('GHS 4.00')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete sale' }));
    await waitFor(() => expect(counterMock.completeSale).toHaveBeenCalledTimes(1));
    expect(counterMock.completeSale.mock.calls[0]![0]).toMatchObject({ paymentMethod: 'CASH', cashGivenPesewas: 2000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Next sale' }));
    expect(search()).not.toHaveFocus();
  });

  it('folds the restock box away and opens it when a sale is refused', async () => {
    counterMock.completeSale.mockResolvedValue({ success: false, error: 'Not enough recorded stock.' });
    render(<SaleScreen onExit={vi.fn()} />);
    expect(screen.queryByRole('checkbox', { name: /Restock not recorded yet/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Take payment/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Complete sale' }));
    expect(await screen.findByRole('checkbox', { name: /Restock not recorded yet/, hidden: true })).toBeInTheDocument();
  });

  it.each([
    ['a small tablet held upright', { touch: true, width: 600, height: 960 }, 'Android'],
    ['a small tablet held sideways', { touch: true, width: 960, height: 600 }, 'Android'],
    ['a tablet whose pen or mouse hides its touch screen', { touch: false, width: 800, height: 1280 }, 'Android'],
    ['an iPad with a trackpad, which calls itself a Mac', { touch: false, width: 810, height: 1080 }, 'Macintosh'],
  ])('puts the cart beside the products on %s', (_name, size, system) => {
    device(size);
    const agent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${system}) Safari`);
    Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    try {
      render(<SaleScreen onExit={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'How many Coca-Cola 350ml, now 2' })).toBeInTheDocument();
    } finally {
      agent.mockRestore();
      Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: 0 });
    }
  });

  it.each([
    ['a phone held sideways', { touch: true, width: 932, height: 430 }],
    ['a counter PC with a mouse', { touch: false, width: 1366, height: 768 }],
  ])('keeps the usual layout on %s', (_name, size) => {
    device(size);
    render(<SaleScreen onExit={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'How many Coca-Cola 350ml' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Restock not recorded yet/ })).toBeInTheDocument();
  });
});
