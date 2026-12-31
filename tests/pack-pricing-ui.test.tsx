// @vitest-environment jsdom
//
// Settings -> Products -> Add product: prices typed for a whole pack are
// divided down to the per-piece prices Counter stores, and a new unit's price
// fills itself in from the factor.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counterMock = vi.hoisted(() => ({
  adminListProducts: vi.fn(),
  categoryList: vi.fn(),
  addProduct: vi.fn(),
  updateProduct: vi.fn(),
  listProductUnits: vi.fn(),
  listPricingTiersForProduct: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
vi.mock('../src/renderer/store/session', () => ({
  useSession: (sel: (s: { workerRole: string }) => unknown) => sel({ workerRole: 'OWNER' }),
}));

import { ProductsTab } from '../src/renderer/screens/settings/ProductsTab';

beforeEach(() => {
  for (const fn of Object.values(counterMock)) fn.mockReset();
  counterMock.adminListProducts.mockResolvedValue({ success: true, data: { products: [] } });
  counterMock.categoryList.mockResolvedValue({ success: true, data: { categories: [] } });
  counterMock.addProduct.mockResolvedValue({
    success: true, data: { productId: 'prod-1', unitIds: ['pu-1'], warnings: [] },
  });
});
afterEach(cleanup);

/** A field by the start of its label; a hint below the field joins its name. */
function field(label: string): HTMLInputElement {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return screen.getByLabelText(new RegExp(`^${escaped}`)) as HTMLInputElement;
}
function type(el: HTMLElement, value: string) {
  fireEvent.change(el, { target: { value } });
}

async function openAddForm() {
  render(<ProductsTab />);
  fireEvent.click(await screen.findByRole('button', { name: '+ Add product' }));
  type(field('SKU'), 'CLUB-625');
  type(field('Name'), 'Club 625ml');
}

describe('Pricing for a whole pack', () => {
  it('stores per-piece prices worked out from pack prices', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Pieces in the pack'), '24');
    type(field('Cost (pack)'), '100');
    type(field('Walk-in (pack)'), '120');
    type(field('Wholesale (pack)'), '110.40');
    type(field('Route (pack)'), '115.20');
    expect(screen.getByText('= 4.17 each')).toBeInTheDocument();
    expect(screen.getByText('= 5.00 each')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await vi.waitFor(() => expect(counterMock.addProduct).toHaveBeenCalledTimes(1));
    expect(counterMock.addProduct.mock.calls[0][0]).toMatchObject({
      costPricePesewas: 417, walkInPricePesewas: 500,
      wholesalePricePesewas: 460, routePricePesewas: 480,
    });
  });

  it('fills a new unit price from the factor, keeping the typed pack price for that pack', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Pieces in the pack'), '24');
    type(field('Cost (pack)'), '90');
    type(field('Walk-in (pack)'), '100');
    type(field('Wholesale (pack)'), '95');
    type(field('Route (pack)'), '98');

    type(field('Unit name'), 'HALF');
    type(field('Pieces in one'), '12');
    expect(field('Price (cedis)').value).toBe('50.04'); // 12 × 4.17

    type(field('Unit name'), 'CRATE');
    type(field('Pieces in one'), '24');
    expect(field('Price (cedis)').value).toBe('100.00'); // not 24 × 4.17
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await vi.waitFor(() => expect(counterMock.addProduct).toHaveBeenCalledTimes(1));
    expect(counterMock.addProduct.mock.calls[0][0].units).toEqual([
      expect.objectContaining({ unitName: 'CRATE', conversionFactor: 24, pricePesewas: 10000 }),
    ]);
  });

  it('leaves a unit price alone once typed by hand', async () => {
    await openAddForm();
    type(field('Walk-in'), '5');
    type(field('Pieces in one'), '24');
    expect(field('Price (cedis)').value).toBe('120.00');
    type(field('Price (cedis)'), '115');
    type(field('Pieces in one'), '12');
    expect(field('Price (cedis)').value).toBe('115');
  });

  it('converts typed per-piece prices when switching to a pack', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Pieces in the pack'), '24');
    fireEvent.click(screen.getByRole('button', { name: 'One piece' }));
    type(field('Walk-in'), '5');
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    expect(field('Walk-in (pack)').value).toBe('120.00');
    fireEvent.click(screen.getByRole('button', { name: 'One piece' }));
    expect(field('Walk-in').value).toBe('5.00');
  });

  it('asks for the pack size before saving', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Cost (pack)'), '100');
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    expect(await screen.findByText(/how many pieces are in the pack/)).toBeInTheDocument();
    expect(counterMock.addProduct).not.toHaveBeenCalled();
  });
});

// zayn sarakin's coke 1.5Ltr: GH¢125 for a pack of 6 was saved as the cost of
// one bottle, and every sale showed a loss.
describe('Selling below cost', () => {
  async function addPcsUnit(price: string) {
    type(field('Unit name'), 'PCS');
    type(field('Pieces in one'), '1');
    type(field('Price (cedis)'), price);
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));
  }

  it('warns when a pack cost is typed as one piece, and saves only on a second press', async () => {
    await openAddForm();
    type(field('Cost'), '125');
    type(field('Walk-in'), '128');
    type(field('Wholesale'), '128');
    type(field('Route'), '128');
    expect(screen.queryByText(/Below cost/)).not.toBeInTheDocument();
    await addPcsUnit('22');
    expect(screen.getByText(/Cost is 125\.00 a piece/)).toBeInTheDocument();
    expect(screen.getByText(/set Prices are for to A whole pack/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    expect(await screen.findByText(/Press Save again/)).toBeInTheDocument();
    expect(counterMock.addProduct).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    await vi.waitFor(() => expect(counterMock.addProduct).toHaveBeenCalledTimes(1));
  });

  it('reads the cost through "A whole pack", so the same numbers there are fine', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Pieces in the pack'), '6');
    type(field('Cost (pack)'), '125');   // 20.83 a bottle
    type(field('Walk-in (pack)'), '128');
    type(field('Wholesale (pack)'), '128');
    type(field('Route (pack)'), '128');
    await addPcsUnit('22');
    expect(screen.queryByText(/Below cost/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await vi.waitFor(() => expect(counterMock.addProduct).toHaveBeenCalledTimes(1));
    expect(counterMock.addProduct.mock.calls[0][0]).toMatchObject({ costPricePesewas: 2083 });
  });

  it('asks to check the pack when the per-piece cost is still above a price', async () => {
    await openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'A whole pack' }));
    type(field('Pieces in the pack'), '2');
    type(field('Cost (pack)'), '125');   // 62.50 a bottle
    type(field('Walk-in (pack)'), '150');
    await addPcsUnit('22');
    expect(screen.getByText(/A pack of 2 at 125 is 62\.50 a piece/)).toBeInTheDocument();
    expect(screen.getByText(/Check the pack's cost/)).toBeInTheDocument();
  });

  it('checks the units already saved on a product being edited', async () => {
    counterMock.adminListProducts.mockResolvedValue({ success: true, data: { products: [{
      id: 'prod-coke', sku: 'COKE-15', barcode: null, name: 'coke 1.5Ltr', category: 'SOFT_DRINK', brand: null,
      packSizeUnits: 6, unitVolumeMl: 1500, isReturnable: false, bottleDepositPesewas: 0,
      costPricePesewas: 12500, walkInPricePesewas: 12800, wholesalePricePesewas: 12800, routePricePesewas: 12800,
      minimumPricePesewas: 0, competitorPricePesewas: null, competitorName: null, competitorCheckedAt: null,
      reorderThreshold: 0, reorderQuantity: 0, primarySupplierId: null, defaultLeadTimeDays: 7, shelfLifeDays: null,
      countClass: null, primaryPurchaseUnitId: null, primarySaleUnitId: null, active: true, unitsOnHand: 0,
      units: [],
    }] } });
    counterMock.listPricingTiersForProduct.mockResolvedValue({ success: true, data: { tiers: [] } });
    counterMock.listProductUnits.mockResolvedValue({ success: true, data: { units: [
      { id: 'u-pack', unitName: 'PACK', conversionFactor: 6, pricePesewas: 12800, isSaleUnit: true, isPurchaseUnit: true, active: true, notes: null },
      { id: 'u-pcs', unitName: 'PCS', conversionFactor: 1, pricePesewas: 2200, isSaleUnit: true, isPurchaseUnit: false, active: true, notes: null },
    ] } });
    render(<ProductsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByText(/PCS sells one for 22\.00/)).toBeInTheDocument();
    expect(screen.getByText(/PACK sells 6 for 128\.00 \(they cost 750\.00\)/)).toBeInTheDocument();

    type(field('Cost'), '20.83');
    expect(screen.queryByText(/Below cost/)).not.toBeInTheDocument();
  });
});
