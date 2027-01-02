// @vitest-environment jsdom
//
// The app frame: sidebar and top bar around every screen once a shift is open.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const child = vi.hoisted(() => {
  // The theme store reads matchMedia as it loads, and jsdom has none.
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  return { mounts: 0 };
});
vi.mock('../src/renderer/lib/ipc', () => ({
  // HomeScreen polls a dozen counts; none matter here.
  counter: new Proxy({}, { get: () => () => Promise.resolve({ success: false, error: 'stub' }) }),
  isDesktopHost: false,
}));
vi.mock('../src/renderer/screens/CustomersScreen', async () => {
  const { useEffect } = await import('react');
  const { AppHeader } = await import('../src/renderer/components/AppHeader');
  return { default: ({ onExit }: { onExit: () => void }) => {
    useEffect(() => { child.mounts += 1; }, []);
    return <AppHeader subtitle="Customers" onBack={onExit} />;
  } };
});

import { AppHeader } from '../src/renderer/components/AppHeader';
import { AppShell, navGroups, type NavCounts } from '../src/renderer/components/AppShell';
import { HomeMenu, waitingItems, type HomeCounts } from '../src/renderer/components/HomeMenu';
import HomeScreen from '../src/renderer/screens/HomeScreen';
import { useSession } from '../src/renderer/store/session';
import { useNavGuard } from '../src/renderer/store/shell';
import { BUSINESS_PROFILE_DEFS } from '../src/shared/lib/businessProfile';

const words = BUSINESS_PROFILE_DEFS.DRINKS.vocabulary;
const NONE: NavCounts = {
  pendingOrders: 0, myVoidRequests: 0, reviewableVoidRequests: 0, myStockRequests: 0,
  reviewableStockRequests: 0, openVarianceCases: 0, uncheckedSupervisorActions: 0,
};
const groupsFor = (role: 'cashier' | 'supervisor' | 'owner', counts: Partial<NavCounts> = {}) => navGroups({
  isSenior: role !== 'cashier', isOwner: role === 'owner', continuing: false, words, counts: { ...NONE, ...counts },
});
const viewsFor = (role: 'cashier' | 'supervisor' | 'owner') => groupsFor(role).flatMap((g) => g.items.map((i) => i.view));

beforeEach(() => {
  window.localStorage.clear();
  child.mounts = 0;
  useSession.setState({ workerId: 'w1', workerName: 'Ama Mensah', workerRole: 'CASHIER', shiftId: 's1', shiftOpenedAt: '2026-12-30T08:02:00Z', shiftOpeningCashPesewas: 5000 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('sidebar destinations', () => {
  it('keeps the approval screens to seniors and staff actions to owners', () => {
    const senior = ['stockApprovals', 'voidApprovals', 'varianceCases', 'intelligence'];
    for (const v of [...senior, 'supervisorActions']) expect(viewsFor('cashier')).not.toContain(v);
    for (const v of senior) expect(viewsFor('supervisor')).toContain(v);
    expect(viewsFor('supervisor')).not.toContain('supervisorActions');
    // Every screen Home can open has a place in the owner's sidebar.
    expect(viewsFor('owner')).toHaveLength(19);
  });

  it('shows what is waiting under More even while it is closed', () => {
    render(<AppShell view="home" groups={groupsFor('supervisor', { reviewableVoidRequests: 2, openVarianceCases: 1 })} onNavigate={vi.fn()} onCloseShift={vi.fn()}>x</AppShell>);
    expect(screen.queryByRole('button', { name: /Void approvals/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More, 3 waiting' }));
    expect(screen.getByRole('button', { name: 'Void approvals, 2 waiting' })).toBeInTheDocument();
  });

  it('names every icon on the sale rail and marks where you are', () => {
    render(<AppShell view="sale" groups={groupsFor('cashier')} onNavigate={vi.fn()} onCloseShift={vi.fn()}>x</AppShell>);
    expect(screen.getByRole('button', { name: 'Sale' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Customers' })).toHaveAttribute('title', 'Customers');
    expect(screen.getByRole('button', { name: 'Close shift' })).toBeInTheDocument();
  });
});

describe('leaving a screen', () => {
  function Busy({ locked, message }: { locked: boolean; message: string | null }) { useNavGuard(locked, message); return null; }
  const mount = (locked: boolean, message: string | null, onNavigate = vi.fn()) => {
    render(<AppShell view="stock" groups={groupsFor('cashier')} onNavigate={onNavigate} onCloseShift={vi.fn()}><Busy locked={locked} message={message} /></AppShell>);
    return onNavigate;
  };

  it('is impossible while a sale is being saved', () => {
    const go = mount(true, null);
    expect(screen.getByRole('button', { name: 'Customers' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close shift' })).toBeDisabled();
    expect(go).not.toHaveBeenCalled();
  });

  it('asks before dropping typed work, and stays if the answer is no', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const go = mount(false, 'This delivery is not saved yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Customers' }));
    expect(confirm).toHaveBeenCalledWith('This delivery is not saved yet.');
    expect(go).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Customers' }));
    expect(go).toHaveBeenCalledWith('customers');
  });
});

describe('top bar', () => {
  it('leaves Home to the sidebar but keeps other ways back, inside the frame', () => {
    const frame = (header: JSX.Element) => <AppShell view="customers" groups={groupsFor('cashier')} onNavigate={vi.fn()} onCloseShift={vi.fn()}>{header}</AppShell>;
    const { rerender } = render(frame(<AppHeader subtitle="Customers" onBack={vi.fn()} />));
    const bar = () => within(screen.getByRole('banner'));
    expect(bar().queryByRole('button', { name: /Home/ })).toBeNull();
    expect(bar().getByRole('heading', { name: 'Customers' })).toBeInTheDocument();
    expect(bar().getByText('AM')).toBeInTheDocument();
    rerender(frame(<AppHeader subtitle="Customer" onBack={vi.fn()} backLabel="Back to customers" />));
    expect(bar().getByRole('button', { name: 'Back to customers' })).toBeInTheDocument();
  });

  it('opens the whole menu in a sheet for phones, and closes it on a choice', () => {
    const go = vi.fn();
    render(<AppShell view="home" groups={groupsFor('cashier')} onNavigate={go} onCloseShift={vi.fn()}><AppHeader subtitle="Home" /></AppShell>);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const sheet = screen.getByRole('dialog', { name: 'Menu' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Reports' }));
    expect(go).toHaveBeenCalledWith('reports');
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull();
  });
});

describe('HomeScreen in the frame', () => {
  const menu = () => within(screen.getByRole('navigation', { name: 'Main menu' }));

  it('moves between screens without going home, and restarts the current one', () => {
    render(<HomeScreen />);
    fireEvent.click(menu().getByRole('button', { name: 'Customers' }));
    expect(screen.getByRole('heading', { name: 'Customers' })).toBeInTheDocument();
    expect(child.mounts).toBe(1);
    fireEvent.click(menu().getByRole('button', { name: 'Customers' }));
    expect(child.mounts).toBe(2);
    fireEvent.click(menu().getByRole('button', { name: 'Home' }));
    expect(screen.getByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('opens the cash count from any screen, and leaving it forgets the amount', () => {
    render(<HomeScreen />);
    fireEvent.click(menu().getByRole('button', { name: 'Customers' }));
    const close = () => fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Close shift' }));
    close();
    // Counting: Close shift is where you are, and no F-key is advertised.
    const bar = within(screen.getByRole('complementary'));
    expect(bar.getByRole('button', { name: 'Close shift' })).toHaveAttribute('aria-current', 'page');
    expect(bar.queryByText(/^F\d+$/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } });
    fireEvent.click(menu().getByRole('button', { name: 'Home' }));
    close();
    expect(screen.getByPlaceholderText('0.00')).toHaveValue('');
  });
});

describe('Waiting for you', () => {
  const ALL: HomeCounts = {
    pendingOrders: 2, oldestOrderAt: '2026-12-30T09:46:00Z', myVoidRequests: 1, reviewableVoidRequests: 1,
    myStockRequests: 1, reviewableStockRequests: 3, openVarianceCases: 2, overdueVarianceCases: 1,
    unresolvedVariancePesewas: 6400, uncheckedSupervisorActions: 4,
    depositsToConfirm: 1, depositsToConfirmPesewas: 80000, oldestDepositAt: '2026-12-30T08:00:00Z',
  };
  const bills = { overdueCount: 1, overduePesewas: 25000, dueNext7DaysCount: 0, dueNext7DaysPesewas: 0, missingDueDateCount: 2 };
  const list = (role: 'cashier' | 'supervisor' | 'owner', counts = ALL) => waitingItems({
    isSenior: role !== 'cashier', isOwner: role === 'owner', counts, bills, now: Date.parse('2026-12-30T10:00:00Z'),
  });

  it('gives each role its own list', () => {
    expect(list('cashier').map((i) => i.view)).toEqual(['pendingOrders', 'void', 'stock']);
    expect(list('supervisor').map((i) => i.view)).toEqual(['pendingOrders', 'voidApprovals', 'stockApprovals', 'moneyOut', 'varianceCases']);
    expect(list('owner').map((i) => i.view)).toEqual(['pendingOrders', 'voidApprovals', 'stockApprovals', 'moneyOut', 'varianceCases', 'supervisorActions', 'reports']);
  });

  it('says what is waiting in plain words', () => {
    const owner = list('owner');
    expect(owner[0]).toMatchObject({ title: '2 WhatsApp orders', detail: 'Oldest came in 14 minutes ago' });
    expect(owner[1]!.title).toBe('1 sale to cancel');
    expect(owner[2]!.title).toBe('3 deliveries to approve');
    expect(owner[3]).toMatchObject({ title: '1 deposit to confirm', detail: 'GHS 800.00 on the way to the bank, taken 2 hours ago' });
    expect(owner[4]!.detail).toBe('GHS 64.00 unresolved, 1 overdue');
    expect(owner[6]).toMatchObject({ title: '1 bill overdue, GHS 250.00', detail: '2 with no due date' });
  });

  it('never says nothing is waiting before it has checked, or when it could not', () => {
    const menu = (checkState: 'checking' | 'failed' | 'done') => <HomeMenu cartItemCount={0} waiting={[]} checkState={checkState} onNavigate={vi.fn()} />;
    const { rerender } = render(menu('checking'));
    expect(screen.getByRole('status')).toHaveTextContent('Checking…');
    rerender(menu('failed'));
    expect(screen.getByRole('status')).toHaveTextContent('couldn’t be checked');
    rerender(menu('done'));
    expect(screen.getByRole('status')).toHaveTextContent('Nothing is waiting.');
  });

  it('opens the screen an item belongs to', () => {
    const go = vi.fn();
    render(<HomeMenu cartItemCount={0} waiting={list('supervisor')} checkState="done" onNavigate={go} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review: 1 sale to cancel' }));
    expect(go).toHaveBeenCalledWith('voidApprovals');
  });
});
