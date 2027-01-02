// AppShell — the frame around every screen once a shift is open: a sidebar of
// places to go, and the screen beside it. On the sale screen the sidebar is a
// narrow rail of icons; below `lg` it is a sheet opened from the top bar.
//
// Presentational: HomeScreen owns navigation, polling and the F-keys. The key
// chips show on Home only, because that is the only screen where those F-keys
// navigate; everywhere else the one that works is F9, home.

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import {
  BanknoteArrowUpIcon, CalendarCheckIcon, ChartColumnIcon, ChevronDownIcon, ClipboardCheckIcon,
  ClipboardListIcon, EllipsisIcon, FileTextIcon, HouseIcon, LightbulbIcon, LockKeyholeIcon,
  MessageCircleIcon, PackageCheckIcon, PackageMinusIcon, PackagePlusIcon, PackageXIcon,
  ReceiptTextIcon, ScaleIcon, SettingsIcon, ShoppingCartIcon, StoreIcon, UserCheckIcon, UsersIcon,
  type LucideIcon,
} from 'lucide-react';
import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import type { BusinessVocabulary } from '../../shared/lib/businessProfile';
import { useIsTablet } from '../hooks/useIsTouch';
import { cn } from '../lib/cn';
import { mayLeaveScreen, useShell } from '../store/shell';
import { Kbd } from './ui/kbd';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet';

export type ShellView =
  | 'home' | 'sale' | 'void' | 'customers' | 'moneyOut'
  | 'stock' | 'stocktake' | 'breakage' | 'consumption' | 'stockApprovals'
  | 'pendingOrders' | 'paperReceipts' | 'voidApprovals' | 'varianceCases' | 'supervisorActions'
  | 'summary' | 'reports' | 'intelligence' | 'settings';

export interface NavItem {
  view: ShellView;
  label: string;
  icon: LucideIcon;
  /** The F-key that opens it from Home. */
  hot?: string;
  /** Things waiting there for this worker. */
  badge?: number;
}
export interface NavGroup { id: 'main' | 'stock' | 'manage' | 'more'; title?: string; items: NavItem[] }

export interface NavCounts {
  pendingOrders: number;
  myVoidRequests: number;
  reviewableVoidRequests: number;
  myStockRequests: number;
  reviewableStockRequests: number;
  openVarianceCases: number;
  uncheckedSupervisorActions: number;
}

/** Everywhere this worker can go. Role gates match Home's. */
export function navGroups({ isSenior, isOwner, continuing, counts, words, friendly = FRIENDLY_UI_ENABLED }: {
  isSenior: boolean; isOwner: boolean; continuing: boolean;
  counts: NavCounts; words: BusinessVocabulary; friendly?: boolean;
}): NavGroup[] {
  const say = (friendlyLabel: string, label: string) => (friendly ? friendlyLabel : label);
  const more: NavItem[] = [
    { view: 'consumption', label: words.staffUse, icon: PackageMinusIcon, hot: 'F3' },
    { view: 'paperReceipts', label: 'Paper receipts', icon: FileTextIcon },
  ];
  if (isSenior) more.push(
    { view: 'stockApprovals', label: say('Approve deliveries', 'Stock approvals'), icon: PackageCheckIcon, badge: counts.reviewableStockRequests },
    { view: 'voidApprovals', label: say('Review sale cancellations', 'Void approvals'), icon: ClipboardCheckIcon, badge: counts.reviewableVoidRequests },
    { view: 'varianceCases', label: say('Differences to check', 'Variance cases'), icon: ScaleIcon, badge: counts.openVarianceCases },
  );
  if (isOwner) more.push({ view: 'supervisorActions', label: 'Staff actions', icon: UserCheckIcon, badge: counts.uncheckedSupervisorActions });
  if (isSenior) more.push({ view: 'intelligence', label: 'Intelligence', icon: LightbulbIcon });

  return [
    { id: 'main', items: [
      { view: 'home', label: 'Home', icon: HouseIcon },
      { view: 'sale', label: continuing ? 'Continue sale' : say(`Sell ${words.items}`, 'Sale'), icon: ShoppingCartIcon, hot: 'F1' },
      { view: 'void', label: 'Recent sales', icon: ReceiptTextIcon, hot: 'F11', badge: counts.myVoidRequests },
      { view: 'customers', label: 'Customers', icon: UsersIcon, hot: 'F6' },
      { view: 'moneyOut', label: 'Money out', icon: BanknoteArrowUpIcon, hot: 'F2' },
    ] },
    { id: 'stock', title: 'Stock', items: [
      { view: 'stock', label: 'Receive stock', icon: PackagePlusIcon, hot: 'F8', badge: counts.myStockRequests },
      { view: 'stocktake', label: say('Count stock', 'Stocktake'), icon: ClipboardListIcon, hot: 'F4' },
      { view: 'breakage', label: say('Damaged stock', 'Breakage'), icon: PackageXIcon, hot: 'F7' },
    ] },
    { id: 'manage', title: 'Manage', items: [
      { view: 'pendingOrders', label: 'WhatsApp orders', icon: MessageCircleIcon, badge: counts.pendingOrders },
      { view: 'summary', label: say('Today’s summary', 'Daily summary'), icon: CalendarCheckIcon, hot: 'F5' },
      { view: 'reports', label: 'Reports', icon: ChartColumnIcon },
      { view: 'settings', label: 'Settings', icon: SettingsIcon, hot: 'F12' },
    ] },
    { id: 'more', title: 'More', items: more },
  ];
}

const MORE_KEY = 'counter.shell.moreOpen';
function readMoreOpen(): boolean {
  try { return window.localStorage.getItem(MORE_KEY) === '1'; } catch { return false; }
}

const ShellContext = createContext<{ openMenu: () => void; menuOnly: boolean } | null>(null);
/** Null outside the frame (sign in, open shift), where the header stands alone. */
export const useAppShell = () => useContext(ShellContext);

export function AppShell({ view, groups, onNavigate, onCloseShift, closingShift = false, locked = false, children }: {
  view: ShellView;
  groups: NavGroup[];
  onNavigate: (view: ShellView) => void;
  onCloseShift: () => void;
  /** Home is on its cash count: mark Close shift, and show no keys (none navigate there). */
  closingShift?: boolean;
  /** Disable the sidebar (Home is closing the shift). Screens use useNavGuard. */
  locked?: boolean;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(readMoreOpen);
  const guard = useShell((s) => s.guard);
  const disabled = locked || guard?.kind === 'locked';
  // A rail of icons relies on hovering for its names, which fingers can't do.
  // On a tablet the sale screen takes that room and the menu button, with
  // named items, opens the sidebar instead.
  const rail = view === 'sale';
  const menuOnly = useIsTablet() && rail;
  const context = useMemo(() => ({ openMenu: () => setMenuOpen(true), menuOnly }), [menuOnly]);

  function leave(go: () => void) {
    if (disabled || !mayLeaveScreen()) return;
    setMenuOpen(false);
    go();
  }
  const nav = (rail: boolean) => (
    <NavList
      view={view} groups={groups} rail={rail} disabled={disabled} closingShift={closingShift}
      moreOpen={moreOpen}
      onToggleMore={() => {
        const next = !moreOpen;
        setMoreOpen(next);
        try { window.localStorage.setItem(MORE_KEY, next ? '1' : '0'); } catch { /* per-device nicety only */ }
      }}
      onNavigate={(to) => leave(() => onNavigate(to))}
      onCloseShift={() => leave(onCloseShift)}
    />
  );

  return (
    <ShellContext.Provider value={context}>
      <div className="flex min-h-screen bg-bg-deep">
        <aside className={cn(
          'sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-border bg-bg-elevated print:hidden',
          !menuOnly && 'lg:flex',
          rail ? 'w-19' : FRIENDLY_UI_ENABLED ? 'w-66' : 'w-59',
        )}>
          {nav(rail)}
        </aside>
        <div className="app-screen min-w-0 flex-1">{children}</div>
      </div>
      {menuOpen && (
        <Sheet onClose={() => setMenuOpen(false)}>
          <SheetContent side="left" className="w-[min(19rem,88%)] gap-0 p-0">
            <SheetTitle className="sr-only">Menu</SheetTitle>
            {nav(false)}
          </SheetContent>
        </Sheet>
      )}
    </ShellContext.Provider>
  );
}

function NavList({ view, groups, rail, disabled, closingShift, moreOpen, onToggleMore, onNavigate, onCloseShift }: {
  view: ShellView; groups: NavGroup[]; rail: boolean; disabled: boolean; closingShift: boolean;
  moreOpen: boolean; onToggleMore: () => void;
  onNavigate: (view: ShellView) => void; onCloseShift: () => void;
}) {
  const onHome = view === 'home' && !closingShift;
  return (
    <>
      <div className={cn('flex h-16 shrink-0 items-center gap-2.5 lg:[@media(max-height:820px)]:h-14', rail ? 'justify-center' : 'px-5')}>
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-ink">
          <StoreIcon aria-hidden="true" className="size-5" />
        </span>
        <span className={rail ? 'sr-only' : 'text-lg font-semibold tracking-tight text-text-primary'}>Counter</span>
      </div>
      <nav aria-label="Main menu" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pt-1.5 pb-2 [scrollbar-width:thin] lg:[@media(max-height:820px)]:gap-2">
        {groups.map((group) => {
          const isMore = group.id === 'more';
          // The screen you are on is never hidden inside a closed group.
          const open = !isMore || moreOpen;
          const shown = open ? group.items : group.items.filter((i) => i.view === view);
          const hiddenBadge = open ? 0 : group.items.reduce((n, i) => n + (i.view === view ? 0 : i.badge ?? 0), 0);
          return (
            <div key={group.id} className="flex flex-col gap-0.5">
              {isMore ? (
                <NavButton
                  icon={EllipsisIcon} label="More" rail={rail} badge={hiddenBadge}
                  aria-expanded={moreOpen} onClick={onToggleMore}
                  trailing={<ChevronDownIcon aria-hidden="true" className={cn('size-4 transition-transform', moreOpen && 'rotate-180')} />}
                />
              ) : group.title && (rail
                ? <div aria-hidden="true" className="mx-3 mb-2 border-t border-border" />
                : <div className="px-3 pb-1 text-xs font-semibold text-text-tertiary">{group.title}</div>)}
              {shown.map((item) => {
                const key = onHome ? item.hot : item.view === 'home' && !closingShift ? 'F9' : undefined;
                return (
                  <NavButton
                    key={item.view} icon={item.icon} label={item.label} rail={rail} badge={item.badge}
                    hot={key} disabled={disabled}
                    aria-current={item.view === view && !closingShift ? 'page' : undefined}
                    onClick={() => onNavigate(item.view)}
                  />
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="shrink-0 border-t border-border px-3 py-2">
        <NavButton
          icon={LockKeyholeIcon} label="Close shift" rail={rail} hot={onHome ? 'F10' : undefined}
          disabled={disabled} onClick={onCloseShift}
          aria-current={closingShift ? 'page' : undefined}
          className={cn('border border-warning', !closingShift && 'text-text-primary')}
        />
      </div>
    </>
  );
}

function NavButton({ icon: Icon, label, rail, badge = 0, hot, trailing, className, ...props }: {
  icon: LucideIcon; label: string; rail: boolean; badge?: number; hot?: string;
  trailing?: ReactNode; className?: string; disabled?: boolean; onClick: () => void;
  'aria-current'?: 'page'; 'aria-expanded'?: boolean;
}) {
  const active = props['aria-current'] === 'page';
  return (
    <button
      type="button"
      data-slot="nav-item"
      aria-label={badge > 0 ? `${label}, ${badge} waiting` : label}
      title={rail ? label : undefined}
      className={cn(
        // Slightly shorter rows on a 768px-high counter PC, so More stays in view.
        'relative flex min-h-11 lg:[@media(max-height:820px)]:min-h-9.5 w-full shrink-0 items-center gap-3 rounded-xl text-left font-medium transition-colors duration-(--duration-fast)',
        'focus-visible:outline-offset-[-3px] disabled:cursor-not-allowed disabled:opacity-50',
        FRIENDLY_UI_ENABLED ? 'text-base' : 'text-sm',
        rail ? 'justify-center' : 'px-3',
        active ? 'bg-accent/10 font-semibold text-accent' : 'text-text-secondary hover:bg-bg-surface hover:text-text-primary',
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      {!rail && <span className="min-w-0 flex-1 leading-tight">{label}</span>}
      {badge > 0 && (
        <span aria-hidden="true" className={cn(
          'flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1.5 text-xs leading-none font-bold text-ink tnum',
          rail && 'absolute top-1 right-1',
        )}>{badge}</span>
      )}
      {!rail && hot && <span aria-hidden="true" className="hidden lg:inline-flex"><Kbd className="border-border text-text-tertiary">{hot}</Kbd></span>}
      {!rail && trailing}
    </button>
  );
}
