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

import { CorrectSaleModal } from '../src/renderer/components/CorrectSaleModal';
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

describe('editing a sale', () => {
  it('lowers a quantity, needs a reason, and gives the difference back', async () => {
    const done = vi.fn();
    counterMock.editSale.mockResolvedValue({ success: true, data: {
      originalSaleId: sale.id, newSaleId: 'sale-new-00def456', totalPesewas: 800, deltaPesewas: -1600,
      changePesewas: null, printerFailed: false, station: 'counter', cashBackPesewas: 1600, creditReducedPesewas: 0,
    } });
    render(<CorrectSaleModal sale={sale} mode="edit" onCancel={() => {}} onDone={done} />);
    expect(screen.getByText('Edit sale #abc123')).toBeInTheDocument();

    const qty = await screen.findByLabelText('Quantity of Star 330ml');
    fireEvent.change(qty, { target: { value: '1' } });
    const save = screen.getByRole('button', { name: /Save & give back GHS 16\.00/ });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'Two came back' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      originalSaleId: sale.id,
      lineChanges: [{ saleLineId: 'sl-1', quantity: 1 }],
      addedLines: [], extraPayment: null, reason: 'Two came back',
    }));
    expect(done.mock.calls[0]![0]).toMatch(/Give the customer GHS 16\.00 back from the drawer/);
  });

  it('changes a price each and sends only that line', async () => {
    counterMock.editSale.mockResolvedValue({ success: true, data: {
      originalSaleId: sale.id, newSaleId: 'sale-new-00def456', totalPesewas: 2100, deltaPesewas: -300,
      changePesewas: null, printerFailed: false, station: 'counter', cashBackPesewas: 300, creditReducedPesewas: 0,
    } });
    render(<CorrectSaleModal sale={sale} mode="edit" onCancel={() => {}} onDone={() => {}} />);
    const price = await screen.findByLabelText('Price each of Star 330ml');
    fireEvent.change(price, { target: { value: '7.x' } });
    expect(screen.getByText('Type a price in cedis, like 12.50.')).toBeInTheDocument();
    fireEvent.change(price, { target: { value: '7.00' } });
    fireEvent.change(screen.getByPlaceholderText(/customer brought two back/), { target: { value: 'Agreed price' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & give back GHS 3\.00/ }));
    await waitFor(() => expect(counterMock.editSale).toHaveBeenCalledWith(expect.objectContaining({
      lineChanges: [{ saleLineId: 'sl-1', quantity: 3, unitPricePesewas: 700 }],
    })));
  });

  it('asks for a void instead when every item is removed', async () => {
    render(<CorrectSaleModal sale={sale} mode="edit" onCancel={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Quantity of Star 330ml'), { target: { value: '0' } });
    expect(screen.getByText('Every item is removed. Void the sale instead.')).toBeInTheDocument();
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
