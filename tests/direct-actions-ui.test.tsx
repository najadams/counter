// @vitest-environment jsdom
//
// The owner's list marks a supervisor's action checked. (Editing a sale on the
// sale screen is in edit-sale-ui.test.tsx.)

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
