// @vitest-environment jsdom
//
// Settings -> Sync -> "Make this branch HQ": owner only, asks to confirm, and
// shows the till as HQ afterwards.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../src/shared/types/ipc';

const counterMock = vi.hoisted(() => ({
  syncGetStatus: vi.fn(),
  syncGetConfig: vi.fn(),
  syncSetConfig: vi.fn(),
  syncAddShop: vi.fn(),
  syncMakeHq: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
const sessionRole = vi.hoisted(() => ({ role: 'OWNER' as string }));
vi.mock('../src/renderer/store/session', () => ({
  useSession: (sel: (s: { workerRole: string }) => unknown) => sel({ workerRole: sessionRole.role }),
}));

import { SyncTab } from '../src/renderer/screens/settings/SyncTab';

const status = (role: 'HQ' | 'SHOP'): SyncStatus => ({
  configured: true, role, shopId: 'OSU', centralUrl: 'https://central.test/functions/v1/',
  lastPushAt: null, lastPullAt: null, pendingCount: 0,
});
let currentRole: 'HQ' | 'SHOP' = 'SHOP';

beforeEach(() => {
  for (const fn of Object.values(counterMock)) fn.mockReset();
  currentRole = 'SHOP';
  sessionRole.role = 'OWNER';
  counterMock.syncGetStatus.mockImplementation(async () => ({ success: true, data: status(currentRole) }));
  counterMock.syncGetConfig.mockImplementation(async () => ({
    success: true, data: { shopId: 'OSU', centralUrl: 'https://central.test/functions/v1/', role: currentRole, hasToken: true },
  }));
});
afterEach(cleanup);

describe('Make this branch HQ', () => {
  it('asks first, then makes the till HQ', async () => {
    counterMock.syncMakeHq.mockImplementation(async () => {
      currentRole = 'HQ';
      return { success: true, data: { role: 'HQ', hqShopId: 'OSU' } };
    });
    render(<SyncTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Make this branch HQ' }));
    expect(counterMock.syncMakeHq).not.toHaveBeenCalled();
    expect(screen.getByText(/Branches will get this till's products and prices/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, make this branch HQ' }));
    expect(await screen.findByText('This till is HQ')).toBeInTheDocument();
    expect(counterMock.syncMakeHq).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Make this branch HQ' })).toBeNull();
  });

  it('shows the reason when the central store refuses', async () => {
    counterMock.syncMakeHq.mockResolvedValue({ success: false, error: 'unauthorized' });
    render(<SyncTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Make this branch HQ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, make this branch HQ' }));
    expect(await screen.findByText('unauthorized')).toBeInTheDocument();
  });

  it('is not offered to a supervisor, and the role is no longer a free choice in the form', async () => {
    sessionRole.role = 'SUPERVISOR';
    render(<SyncTab />);
    await screen.findByText(/Provisioned/);
    expect(screen.queryByRole('button', { name: 'Make this branch HQ' })).toBeNull();
    expect(screen.queryByText('HQ (owns the catalog)')).toBeNull();
  });
});
