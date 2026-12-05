// @vitest-environment jsdom
//
// A supervisor/owner edits a sale in the Edit dialog (quantities down, a
// reason, money given back), and the owner's list marks a supervisor's action
// checked.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counterMock = vi.hoisted(() => ({
  getSaleLines: vi.fn(),
  searchProducts: vi.fn(),
  editSale: vi.fn(),
  correctSale: vi.fn(),
  directActionList: vi.fn(),
  directActionCheck: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
vi.mock('../src/renderer/store/paymentSettings', () => ({ useBankInUse: () => true }));

import { EditSaleModal } from '../src/renderer/components/EditSaleModal';
import { useSession } from '../src/renderer/store/session';
import SupervisorActionsScreen from '../src/renderer/screens/SupervisorActionsScreen';

const sale = {
  id: 'sale-000000abc123', channel: 'WALK_IN', totalPesewas: 2400, workerName: 'Ama',
  paymentMethod: 'CASH', customerName: null,
};

beforeEach(() => {
  for (const fn of Object.values(counterMock)) fn.mockReset();
  counterMock.getSaleLines.mockResolvedValue({ success: true, data: {
    saleId: sale.id, channel: 'WALK_IN', customerId: null, customerName: null,
    lines: [{ saleLineId: 'sl-1', productId: 'p-star', productSku: 'STAR-330', productName: 'Star 330ml',
      quantity: 3, unitPricePesewas: 800, unitsOnHand: 20, unitId: null, unitName: 'UNIT', factor: 1 }],
  } });
  counterMock.searchProducts.mockResolvedValue({ success: true, data: { products: [] } });
});
afterEach(() => cleanup());

const edited = (over: object = {}) => ({ success: true, data: {
  originalSaleId: sale.id, newSaleId: 'sale-new-00def456', totalPesewas: 800, deltaPesewas: -1600,
  changePesewas: null, printerFailed: false, station: 'counter', cashBackPesewas: 1600, creditReducedPesewas: 0, ...over,
} });

describe('editing a sale', () => {
  afterEach(() => useSession.setState({ workerRole: null }));

  it('shows every item of the sale with − / + and remove, and the owner saves without a reason', async () => {
    useSession.setState({ workerRole: 'OWNER' });
    const done = vi.fn();
    counterMock.editSale.mockResolvedValue(edited());
    render(<EditSaleModal sale={sale} onCancel={() => {}} onDone={done} />);
    expect(screen.getByText('Edit sale #abc123')).toBeInTheDocument();
    expect(await screen.findByLabelText('Quantity of Star 330ml')).toHaveValue(3);
    fireEvent.click(screen.getByRole('button', { name: 'One less Star 330ml' }));
    fireEvent.click(screen.getByRole('button', { name: 'One less Star 330ml' }));
    expect(screen.getByLabelText('Quantity of Star 330ml')).toHaveValue(1);
    expect(screen.queryByPlaceholderText(/customer brought two back/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save & give back GHS 16\.00/ }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      originalSaleId: sale.id, lineChanges: [{ saleLineId: 'sl-1', quantity: 1 }],
      addedLines: [], extraPayment: null, reason: '',
    }));
    expect(done.mock.calls[0]![0]).toMatch(/Give the customer GHS 16\.00 back from the drawer/);
  });

  it('a supervisor gives a reason', async () => {
    useSession.setState({ workerRole: 'SUPERVISOR' });
    counterMock.editSale.mockResolvedValue(edited());
    render(<EditSaleModal sale={sale} onCancel={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Quantity of Star 330ml'), { target: { value: '1' } });
    const save = screen.getByRole('button', { name: /Save & give back GHS 16\.00/ });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'Two came back' } });
    fireEvent.click(save);
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Two came back' })));
  });

  it('changes a price each and sends only that line', async () => {
    useSession.setState({ workerRole: 'OWNER' });
    counterMock.editSale.mockResolvedValue(edited({ totalPesewas: 2100, deltaPesewas: -300, cashBackPesewas: 300 }));
    render(<EditSaleModal sale={sale} onCancel={() => {}} onDone={() => {}} />);
    const price = await screen.findByLabelText('Price each of Star 330ml');
    expect(price).toHaveValue('8.00');
    fireEvent.change(price, { target: { value: '7.x' } });
    expect(screen.getByText('Type a price in cedis, like 12.50.')).toBeInTheDocument();
    fireEvent.change(price, { target: { value: '7.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & give back GHS 3\.00/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      lineChanges: [{ saleLineId: 'sl-1', quantity: 3, unitPricePesewas: 700 }],
    })));
  });

  it('adding a product already in the sale raises its quantity; a new one is added and collected', async () => {
    useSession.setState({ workerRole: 'OWNER' });
    counterMock.searchProducts.mockResolvedValue({ success: true, data: { products: [
      { id: 'p-star', name: 'Star 330ml', sku: 'STAR-330', unitPricePesewas: 800, defaultUnitId: null, defaultUnitName: 'UNIT' },
      { id: 'p-coke', name: 'Coke 350ml', sku: 'COKE', unitPricePesewas: 500, defaultUnitId: null, defaultUnitName: 'UNIT' },
    ] } });
    counterMock.editSale.mockResolvedValue(edited({ deltaPesewas: 1300 }));
    render(<EditSaleModal sale={sale} onCancel={() => {}} onDone={() => {}} />);
    await screen.findByLabelText('Quantity of Star 330ml');
    fireEvent.change(screen.getByLabelText('Add an item'), { target: { value: 'star' } });
    fireEvent.click(await screen.findByRole('button', { name: /Star 330ml STAR-330/ }));
    expect(screen.getByLabelText('Quantity of Star 330ml')).toHaveValue(4);
    fireEvent.change(screen.getByLabelText('Add an item'), { target: { value: 'coke' } });
    fireEvent.click(await screen.findByRole('button', { name: /Coke 350ml COKE/ }));
    expect(screen.getByText('Added')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save & collect GHS 13\.00/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      lineChanges: [{ saleLineId: 'sl-1', quantity: 4 }],
      addedLines: [{ productId: 'p-coke', quantity: 1, unitPricePesewas: 500, unitId: undefined }],
      extraPayment: expect.objectContaining({ method: 'CASH' }),
    })));
  });

  it('removes an item, puts it back, and asks for a void when everything is removed', async () => {
    useSession.setState({ workerRole: 'OWNER' });
    render(<EditSaleModal sale={sale} onCancel={() => {}} onDone={() => {}} />);
    await screen.findByLabelText('Quantity of Star 330ml');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Star 330ml' }));
    expect(screen.getByText('Every item is removed. Void the sale instead.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Put back/ }));
    expect(screen.getByLabelText('Quantity of Star 330ml')).toHaveValue(3);
    expect(screen.getByRole('button', { name: 'Nothing changed yet' })).toBeDisabled();
  });
});

describe("the owner's supervisor actions list", () => {
  it('marks an action checked', async () => {
    const row = {
      id: 'sda-1', kind: 'SALE_VOID' as const, entityId: 'svr-1', saleId: sale.id, workerId: 'sup', workerName: 'Kofi',
      summary: 'Voided sale #abc123 by Ama', amountPesewas: 2400, reason: 'Rung twice',
      createdAt: '2026-11-30T10:00:00Z', checkedBy: null, checkedByName: null, checkedAt: null,
    };
    counterMock.directActionList.mockResolvedValue({ success: true, data: { actions: [row] } });
    counterMock.directActionCheck.mockResolvedValue({ success: true, data: { ...row, checkedBy: 'own', checkedAt: 'x' } });
    render(<SupervisorActionsScreen onExit={() => {}} />);
    expect(await screen.findByText('Voided a sale')).toBeInTheDocument();
    expect(screen.getByText('Reason: Rung twice')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark checked' }));
    await waitFor(() => expect(counterMock.directActionCheck).toHaveBeenCalledWith('sda-1'));
  });
});
