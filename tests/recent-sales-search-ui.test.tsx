// @vitest-environment jsdom
//
// Recent sales: the search box and filters reach the main-process search,
// Load more asks for the next page, and an older sale shows its date.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counterMock = vi.hoisted(() => ({
  searchSales: vi.fn(),
  getSaleReceipt: vi.fn(),
  getSaleLines: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
vi.mock('../src/renderer/components/AppHeader', () => ({ AppHeader: () => null }));

import VoidSaleScreen from '../src/renderer/screens/VoidSaleScreen';
import { useSession } from '../src/renderer/store/session';

function row(id: string, createdAt: string, over: object = {}) {
  return {
    id, createdAt, channel: 'WALK_IN', totalPesewas: 2400, paymentMethod: 'CASH',
    workerName: 'Ama', customerName: null, voided: false, lineCount: 1, cashPesewas: 2400,
    voidRequest: null, ...over,
  };
}

function lastRequest() {
  return counterMock.searchSales.mock.calls.at(-1)![0];
}

beforeEach(() => {
  for (const fn of Object.values(counterMock)) fn.mockReset();
  useSession.setState({ workerRole: 'SUPERVISOR', workerId: 'w-ama' });
  counterMock.searchSales.mockResolvedValue({ success: true, data: {
    sales: [row('sale-0000000aaa111', new Date().toISOString()), row('sale-0000000bbb222', '2025-03-04T10:15:00.000Z')],
    hasMore: true,
    workers: [{ id: 'w-ama', name: 'Ama' }, { id: 'w-kofi', name: 'Kofi' }],
  } });
});
afterEach(() => { cleanup(); useSession.setState({ workerRole: null, workerId: null }); });

describe('Recent sales search', () => {
  it('loads the newest sales and the worker list, and shows the date of an older sale', async () => {
    render(<VoidSaleScreen onExit={() => {}} />);
    await screen.findByText('#aaa111');
    expect(counterMock.searchSales).toHaveBeenCalledWith(expect.objectContaining({ limit: 50, includeWorkers: true, status: 'ALL' }));
    expect(screen.getByRole('option', { name: 'Kofi' })).toBeInTheDocument();
    expect(screen.getByText(/2025/)).toHaveTextContent(/Mar/);
    expect(screen.getByText('2+ sales')).toBeInTheDocument();
  });

  it('searches by text after typing stops, and filters by worker, payment and status', async () => {
    render(<VoidSaleScreen onExit={() => {}} />);
    await screen.findByText('#aaa111');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'esi' } });
    await waitFor(() => expect(lastRequest()).toEqual(expect.objectContaining({ query: 'esi', limit: 50 })));
    fireEvent.change(screen.getByLabelText('Worker'), { target: { value: 'w-kofi' } });
    fireEvent.change(screen.getByLabelText('Payment'), { target: { value: 'MOMO' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'VOIDED' } });
    await waitFor(() => expect(lastRequest()).toEqual(expect.objectContaining({
      query: 'esi', workerId: 'w-kofi', payment: 'MOMO', status: 'VOIDED', includeWorkers: false,
    })));
  });

  it('Today sends the local day as a from/to range; the total is sent in pesewas', async () => {
    render(<VoidSaleScreen onExit={() => {}} />);
    await screen.findByText('#aaa111');
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.change(screen.getByLabelText('Total (GHS)'), { target: { value: '24.50' } });
    await waitFor(() => expect(lastRequest().totalPesewas).toBe(2450));
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    expect(lastRequest()).toEqual(expect.objectContaining({ from: start.toISOString(), to: end.toISOString() }));
    expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not search with a total that is not an amount', async () => {
    render(<VoidSaleScreen onExit={() => {}} />);
    await screen.findByText('#aaa111');
    const calls = counterMock.searchSales.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Total (GHS)'), { target: { value: '24.5.0' } });
    expect(await screen.findByText(/Type the total as an amount/)).toBeInTheDocument();
    expect(counterMock.searchSales.mock.calls.length).toBe(calls);
  });

  it('Load more asks for the next page; Clear filters goes back to everything', async () => {
    render(<VoidSaleScreen onExit={() => {}} />);
    await screen.findByText('#aaa111');
    fireEvent.click(screen.getByRole('button', { name: 'Load 50 more' }));
    await waitFor(() => expect(lastRequest().limit).toBe(100));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'ACTIVE' } });
    await waitFor(() => expect(lastRequest()).toEqual(expect.objectContaining({ status: 'ACTIVE', limit: 50 })));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(lastRequest()).toEqual(expect.objectContaining({ status: 'ALL', payment: null, query: null })));
  });

  it('says so when nothing matches', async () => {
    counterMock.searchSales.mockResolvedValue({ success: true, data: { sales: [], hasMore: false, workers: [] } });
    render(<VoidSaleScreen onExit={() => {}} />);
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'nothing' } });
    expect(await screen.findByText('No sales match these filters.')).toBeInTheDocument();
  });
});
