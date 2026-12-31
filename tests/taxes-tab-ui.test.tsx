// @vitest-environment jsdom
// Reports → Money → Taxes in both builds. Run again with COUNTER_VAT=1 for the
// VAT build's page.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportsTaxesResponse } from '../src/shared/types/ipc';

const api = vi.hoisted(() => ({ reportsTaxes: vi.fn(), recordTaxPayment: vi.fn() }));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: api }));

import { TaxesTab } from '../src/renderer/screens/reports/TaxesTab';

const VAT_ON = process.env['COUNTER_VAT'] === '1';
const tax = VAT_ON ? 1_667 : 0;
const data: ReportsTaxesResponse = {
  fromDate: '2026-12-01', toDate: '2026-12-31',
  salesInclusivePesewas: 18_000, salesTaxablePesewas: VAT_ON ? 15_000 : 0,
  outputVatPesewas: 0, outputNhilPesewas: 0, outputGetfundPesewas: 0, outputTaxTotalPesewas: 0,
  soldGoodsInclusiveCostPesewas: 10_000, soldGoodsTaxableCostPesewas: 10_000 - tax,
  purchaseInclusivePesewas: 0, purchaseTaxablePesewas: 0,
  inputVatPesewas: tax, inputNhilPesewas: 0, inputGetfundPesewas: 0, inputTaxTotalPesewas: tax,
  netVatPayablePesewas: 0 - tax, taxPaidPesewas: 500, taxBalancePesewas: VAT_ON ? -tax - 500 : 0,
  saleCount: 1, voidedSaleCount: 0, voidedSalesInclusivePesewas: 0, voidedOutputTaxTotalPesewas: 0,
  supplierInvoiceCount: 0, byDay: [], voidedReceipts: [], supplierInputs: [],
  taxPayments: [{
    id: 'tp-1', taxPeriodFrom: '2026-12-01', taxPeriodTo: '2026-12-31', amountPesewas: 500,
    paymentMethod: 'CASH', paymentReference: 'GRA-77', paidAt: '2026-12-10T12:00:00.000Z',
    notes: null, workerName: 'Dad', shiftId: null,
  }],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.reportsTaxes.mockResolvedValue({ success: true, data });
});
afterEach(() => cleanup());

describe('Taxes page', () => {
  it('lists recorded tax payments and can record one, in either build', async () => {
    render(<TaxesTab reportAccessToken="t" />);
    expect(await screen.findByText('GRA-77')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Record tax payment' }));
    expect(screen.getByRole('button', { name: 'Save tax payment' })).toBeInTheDocument();
  });

  it.runIf(!VAT_ON)('says there is no VAT, and shows no credit, payable or input tax', async () => {
    const { container } = render(<TaxesTab reportAccessToken="t" />);
    expect(await screen.findByText(/does not charge VAT/)).toBeInTheDocument();
    expect(screen.getByText('Tax paid in this period')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/credit|output tax|input tax|tax to pay|balance outstanding|VAT-inclusive|NHIL/i);
  });

  it.runIf(VAT_ON)('keeps the full VAT working', async () => {
    render(<TaxesTab reportAccessToken="t" />);
    expect(await screen.findByText('Tax credit')).toBeInTheDocument();
    for (const text of ['Overpaid credit', 'Input tax from cost', 'Payable calculation', 'Daily net tax', 'Supplier invoice evidence']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.queryByText(/does not charge VAT/)).not.toBeInTheDocument();
  });
});
