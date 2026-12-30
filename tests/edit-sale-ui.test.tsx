// @vitest-environment jsdom
//
// Edit opens a rung sale on the sale screen, like Duplicate: the cart is
// changed as usual, removed items stay listed with Put back, and Save changes
// (F2) sends only what changed. A cashier changes quantities only and gives a
// reason; an owner saves without one.

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counterMock = vi.hoisted(() => ({
  searchProducts: vi.fn(),
  topSellers: vi.fn(),
  activationStatus: vi.fn(),
  getBestPricingTier: vi.fn(),
  searchCustomers: vi.fn(),
  completeSale: vi.fn(),
  editSale: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
vi.mock('../src/renderer/lib/feedback', () => ({ chimeSuccess: vi.fn(), chimeWarning: vi.fn(), flashBody: vi.fn() }));
vi.mock('../src/renderer/store/paymentSettings', () => ({ useBankInUse: () => true }));

import SaleScreen from '../src/renderer/screens/SaleScreen';
import { useCart, type CartLine } from '../src/renderer/store/cart';
import { useSession } from '../src/renderer/store/session';

const SALE = 'sale-000000abc123';
const starLine: CartLine = {
  productId: 'p-star', sku: 'STAR', name: 'Star 330ml', unitId: null, unitName: 'UNIT', factor: 1,
  basePricePesewas: 800, unitPricePesewas: 800, appliedTierId: null, appliedTierMinQuantity: null,
  quantity: 3, unitsOnHand: 20, saleLineId: 'sl-1',
};
const clubLine: CartLine = { ...starLine, productId: 'p-club', sku: 'CLUB', name: 'Club 625ml', quantity: 1, unitPricePesewas: 1200, basePricePesewas: 1200, saleLineId: 'sl-2' };

let shift = 0;
function openEdit(role: string, lines: CartLine[] = [starLine]) {
  useSession.setState({ shiftId: `shift-edit-${++shift}`, workerName: 'Ama', workerRole: role as never });
  const total = lines.reduce((s, l) => s + l.quantity * l.unitPricePesewas, 0);
  useCart.getState().startEditing(
    { saleId: SALE, totalPesewas: total, workerName: 'Ama', paymentMethod: 'CASH', customerName: null,
      quantitiesOnly: role === 'COUNTER' },
    lines, 'WALK_IN', null,
  );
}

const edited = (over: object = {}) => ({ success: true, data: {
  originalSaleId: SALE, newSaleId: 'sale-new-00def456', totalPesewas: 800, deltaPesewas: -1600,
  changePesewas: null, printerFailed: false, station: 'counter', cashBackPesewas: 1600, creditReducedPesewas: 0, ...over,
} });

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  for (const fn of Object.values(counterMock)) fn.mockReset();
  counterMock.activationStatus.mockResolvedValue({ success: true, data: { salesBlocked: false } });
  counterMock.searchProducts.mockResolvedValue({ success: true, data: { products: [] } });
  counterMock.topSellers.mockResolvedValue({ success: true, data: { products: [] } });
  counterMock.getBestPricingTier.mockResolvedValue({ success: true, data: { tier: null } });
  counterMock.searchCustomers.mockResolvedValue({ success: true, data: { customers: [] } });
  useCart.getState().clear();
});
afterEach(() => { cleanup(); useCart.getState().clear(); useSession.setState({ workerRole: null }); });

describe('editing a sale on the sale screen', () => {
  it('an owner lowers a quantity and saves without a reason', async () => {
    openEdit('OWNER');
    counterMock.editSale.mockResolvedValue(edited());
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText(/Editing sale #abc123/)).toBeInTheDocument();
    // No payment buttons while editing: one Save changes.
    expect(screen.queryByRole('button', { name: /Complete sale/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    expect(screen.getByText('Was 3 × 8.00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    expect(screen.queryByPlaceholderText(/customer brought two back/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save & give back GHS 16\.00/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith({
      originalSaleId: SALE, lineChanges: [{ saleLineId: 'sl-1', quantity: 1 }],
      addedLines: [], extraPayment: null, reason: '', allowUnrecordedStock: false,
    }));
    await waitFor(() => expect(useCart.getState().editing).toBeNull());
    expect(useCart.getState().lines).toEqual([]);
    expect(screen.getByText(/Give the customer GHS 16\.00 back from the drawer/)).toBeInTheDocument();
  });

  it('F2 opens the save dialog, and nothing changed keeps it shut', async () => {
    openEdit('OWNER');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: /Save changes/ })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'F2' });
    expect(screen.getByText(/Change something in the cart first/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.keyDown(window, { key: 'F2' });
    expect(screen.getByText('Save changes to sale #abc123')).toBeInTheDocument();
  });

  it('a removed item stays listed and goes back with Put back', async () => {
    openEdit('SUPERVISOR', [starLine, clubLine]);
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getAllByRole('button', { name: 'remove' })[0]!);
    expect(screen.getByText(/Removed — was 1 × 12\.00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Put back/ }));
    expect(useCart.getState().lines.map((l) => l.saleLineId).sort()).toEqual(['sl-1', 'sl-2']);
    expect(screen.queryByText(/Removed — was/)).toBeNull();
  });

  it('a supervisor adds an item: it is sent as added, collected, with a reason', async () => {
    openEdit('SUPERVISOR');
    counterMock.editSale.mockResolvedValue(edited({ deltaPesewas: 1200, totalPesewas: 3600, cashBackPesewas: 0 }));
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {
      useCart.getState().addLine({ productId: 'p-club', sku: 'CLUB', name: 'Club 625ml', unitPricePesewas: 1200, unitsOnHand: 5 });
    });
    expect(screen.getByText('Added')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    const save = screen.getByRole('button', { name: /Save & collect GHS 12\.00/ });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'Forgot the Club' } });
    fireEvent.click(save);
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      lineChanges: [],
      addedLines: [{ productId: 'p-club', quantity: 1, unitPricePesewas: 1200, unitId: undefined }],
      extraPayment: { method: 'CASH', reference: null, cashGivenPesewas: null },
      reason: 'Forgot the Club',
    })));
  });

  const crate = { id: 'u-crate', unitName: 'CRATE', conversionFactor: 24, pricePesewas: 18_000 };
  const restock = () => screen.queryByRole('checkbox', { name: /Restock not recorded yet/ });

  it('has one restock box, in the save window, and it is what gets sent', async () => {
    openEdit('OWNER');
    counterMock.editSale.mockResolvedValue(edited({ deltaPesewas: 15_600, cashBackPesewas: 0 }));
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => { useCart.getState().swapUnit('p-star', crate as never, null); });
    expect(restock()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    fireEvent.click(restock()!);
    fireEvent.click(screen.getByRole('button', { name: /Save & collect/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({ allowUnrecordedStock: true })));
  });

  it('changing a crate to a bottle takes no more stock, so it does not ask', async () => {
    openEdit('OWNER', [{ ...starLine, unitId: 'u-crate', unitName: 'CRATE', factor: 24, quantity: 1, unitPricePesewas: 18_000 }]);
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {
      useCart.getState().swapUnit('p-star', { id: 'u-unit', unitName: 'UNIT', conversionFactor: 1, pricePesewas: 800 } as never, 'u-crate');
    });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    expect(restock()).toBeNull();
  });

  it('offers the restock box when the save is refused for stock', async () => {
    openEdit('OWNER');
    counterMock.editSale.mockResolvedValue({ success: false, error: 'Star 330ml: only 0 smallest units recorded, 2 needed. Record restock, reduce quantity, or select “Restock not recorded yet” if the goods are here.' });
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    expect(restock()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save & give back/ }));
    await waitFor(() => expect(restock()).not.toBeNull());
  });

  it('says why Save is off when the reason is missing or too short', async () => {
    openEdit('SUPERVISOR');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    expect(screen.getByText(/Type a reason to save/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'Wrong size' } });
    expect(screen.queryByText(/Type a reason to save/)).toBeNull();
  });

  it('a cashier changes quantities only: no search, no new items, no unit swap, a reason', async () => {
    openEdit('COUNTER');
    counterMock.editSale.mockResolvedValue(edited({ deltaPesewas: -800, cashBackPesewas: 800 }));
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText(/Extra items are a new sale/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Search by SKU/)).toBeDisabled();
    expect(screen.queryByTitle('Swap unit')).toBeNull();
    expect(screen.queryByRole('button', { name: /Change price of/ })).toBeNull();
    act(() => {
      useCart.getState().addLine({ productId: 'p-club', sku: 'CLUB', name: 'Club 625ml', unitPricePesewas: 1200, unitsOnHand: 5 });
    });
    expect(useCart.getState().lines).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'One came back' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & give back GHS 8\.00/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      lineChanges: [{ saleLineId: 'sl-1', quantity: 2 }], addedLines: [], reason: 'One came back',
    })));
  });

  it('Cancel edit empties the cart and leaves edit mode', async () => {
    openEdit('OWNER');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel edit' })[0]!);
    expect(useCart.getState().editing).toBeNull();
    expect(useCart.getState().lines).toEqual([]);
    expect(screen.queryByText(/Editing sale/)).toBeNull();
  });
});
