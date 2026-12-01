// @vitest-environment jsdom
//
// A supervisor, owner or founder types a cart line's price on the sale screen;
// a cashier only sees it. The typed price survives tiers and channel changes,
// Esc in the price box doesn't clear the cart, and blank goes back to the
// catalog price.

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counterMock = vi.hoisted(() => ({
  searchProducts: vi.fn(),
  topSellers: vi.fn(),
  activationStatus: vi.fn(),
  getBestPricingTier: vi.fn(),
  searchCustomers: vi.fn(),
  completeSale: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
vi.mock('../src/renderer/lib/feedback', () => ({ chimeSuccess: vi.fn(), chimeWarning: vi.fn(), flashBody: vi.fn() }));

import SaleScreen from '../src/renderer/screens/SaleScreen';
import { useCart } from '../src/renderer/store/cart';
import { useSession } from '../src/renderer/store/session';

const star = { productId: 'p-star', sku: 'STAR', name: 'Star Beer 330ml', unitPricePesewas: 800, unitsOnHand: 24, unitId: null };

let shift = 0;
function start(role: string) {
  useSession.setState({ shiftId: `shift-price-${++shift}`, workerName: 'Kofi', workerRole: role as never });
  useCart.getState().addLine({ ...star, quantity: 2 });
}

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
afterEach(() => { cleanup(); useCart.getState().clear(); });

describe('setting a price on the sale screen', () => {
  it('a supervisor types a lower price; the line, the total and the badge follow', async () => {
    start('SUPERVISOR');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Change price of Star Beer 330ml/ }));
    const box = screen.getByLabelText('Price each of Star Beer 330ml');
    fireEvent.change(box, { target: { value: '6.50' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(useCart.getState().lines[0]).toMatchObject({ unitPricePesewas: 650, priceSet: true, basePricePesewas: 800 });
    expect(useCart.getState().totalPesewas()).toBe(1300);
    expect(screen.getByText('price changed')).toBeInTheDocument();
  });

  it('Esc in the price box cancels the typing and keeps the cart', async () => {
    start('OWNER');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Change price of/ }));
    const box = screen.getByLabelText('Price each of Star Beer 330ml');
    fireEvent.change(box, { target: { value: '1' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(useCart.getState().lines).toHaveLength(1);
    expect(useCart.getState().lines[0]).toMatchObject({ unitPricePesewas: 800 });
  });

  it('blank goes back to the catalog price', async () => {
    start('FOUNDER');
    useCart.getState().setLinePrice('p-star', null, 1000);
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Change price of/ }));
    const box = screen.getByLabelText('Price each of Star Beer 330ml');
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(useCart.getState().lines[0]).toMatchObject({ unitPricePesewas: 800, priceSet: false });
  });

  it('a cashier sees the price but cannot change it', async () => {
    start('CASHIER');
    render(<SaleScreen onExit={vi.fn()} />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /Change price of/ })).toBeNull();
    expect(screen.getByText(/× 8\.00/)).toBeInTheDocument();
  });
});

describe('the cart keeps a typed price', () => {
  it('through a tier and a channel reprice, and sends priceSet', () => {
    useCart.getState().addLine({ ...star, quantity: 30 });
    useCart.getState().setLinePrice('p-star', null, 900);
    useCart.getState().applyTier('p-star', { id: 'tier-1', unitPricePesewas: 700, minQuantity: 24 }, null);
    useCart.getState().repriceLines([{ productId: 'p-star', unitId: null, unitPricePesewas: 750 }]);
    expect(useCart.getState().lines[0]).toMatchObject({ unitPricePesewas: 900, priceSet: true, basePricePesewas: 750, appliedTierId: null });
  });
});
