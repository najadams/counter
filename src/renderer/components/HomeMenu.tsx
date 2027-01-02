// HomeMenu — what Home shows while a shift is open: one big Sell button, the
// four other everyday screens, and what is waiting for this worker. Everywhere
// else is in the sidebar (AppShell).
//
// Presentational: HomeScreen owns polling, shortcuts and navigation. No sales
// figures or customer analytics here (the owner's rule).

import type { ReactNode } from 'react';
import {
  BanknoteArrowUpIcon, CircleCheckIcon, LandmarkIcon, ClipboardCheckIcon, FileClockIcon, MessageCircleIcon, PackageCheckIcon,
  PackagePlusIcon, ReceiptTextIcon, ScaleIcon, ShoppingCartIcon, UserCheckIcon, UsersIcon, type LucideIcon,
} from 'lucide-react';
import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import { formatMoneyWithCurrency } from '../../shared/lib/money';
import type { ManagementHomeWarningsResponse } from '../../shared/types/ipc';
import { cn } from '../lib/cn';
import { useVocabulary } from '../store/business';
import type { NavCounts, ShellView } from './AppShell';
import { Button } from './ui/button';
import { Kbd } from './ui/kbd';

export interface HomeCounts extends NavCounts {
  /** When the longest-waiting WhatsApp order came in. */
  oldestOrderAt: string | null;
  overdueVarianceCases: number;
  unresolvedVariancePesewas: number;
  /** Cash taken for the bank that nobody has confirmed (supervisors and owners). */
  depositsToConfirm: number;
  depositsToConfirmPesewas: number;
  oldestDepositAt: string | null;
}

export interface WaitingItem {
  view: ShellView;
  icon: LucideIcon;
  title: string;
  detail: string;
  action: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  if (minutes < 48 * 60) return `${plural(Math.floor(minutes / 60), 'hour')} ago`;
  return `${plural(Math.floor(minutes / 1440), 'day')} ago`;
}

/** Everything waiting on (or for) this worker, most urgent first. */
export function waitingItems({ isSenior, isOwner, counts, bills, now = Date.now() }: {
  isSenior: boolean; isOwner: boolean; counts: HomeCounts;
  bills: ManagementHomeWarningsResponse | null; now?: number;
}): WaitingItem[] {
  const items: WaitingItem[] = [];
  if (counts.pendingOrders > 0) items.push({
    view: 'pendingOrders', icon: MessageCircleIcon, title: plural(counts.pendingOrders, 'WhatsApp order'),
    detail: counts.oldestOrderAt ? `Oldest came in ${ago(counts.oldestOrderAt, now)}` : 'Accept or decline', action: 'Open orders',
  });
  if (isSenior) {
    if (counts.reviewableVoidRequests > 0) items.push({
      view: 'voidApprovals', icon: ClipboardCheckIcon, title: `${plural(counts.reviewableVoidRequests, 'sale')} to cancel`,
      detail: 'A worker asked. Approve or decline.', action: 'Review',
    });
    if (counts.reviewableStockRequests > 0) items.push({
      view: 'stockApprovals', icon: PackageCheckIcon, title: `${plural(counts.reviewableStockRequests, 'delivery', 'deliveries')} to approve`,
      detail: 'Stock doesn’t change until you approve.', action: 'Review',
    });
    if (counts.depositsToConfirm > 0) items.push({
      view: 'moneyOut', icon: LandmarkIcon, title: `${plural(counts.depositsToConfirm, 'deposit')} to confirm`,
      detail: `${formatMoneyWithCurrency(counts.depositsToConfirmPesewas)} on the way to the bank${counts.oldestDepositAt ? `, taken ${ago(counts.oldestDepositAt, now)}` : ''}`, action: 'Confirm',
    });
    if (counts.openVarianceCases > 0) items.push({
      view: 'varianceCases', icon: ScaleIcon, title: `${plural(counts.openVarianceCases, 'difference')} to check`,
      detail: `${formatMoneyWithCurrency(counts.unresolvedVariancePesewas)} unresolved${counts.overdueVarianceCases > 0 ? `, ${counts.overdueVarianceCases} overdue` : ''}`, action: 'Check',
    });
  } else {
    if (counts.myVoidRequests > 0) items.push({
      view: 'void', icon: ReceiptTextIcon, title: `${plural(counts.myVoidRequests, 'cancel request')} sent`,
      detail: 'Waiting for a supervisor.', action: 'See',
    });
    if (counts.myStockRequests > 0) items.push({
      view: 'stock', icon: PackagePlusIcon, title: `${plural(counts.myStockRequests, 'delivery', 'deliveries')} sent`,
      detail: 'Waiting for a supervisor.', action: 'See',
    });
  }
  if (isOwner) {
    if (counts.uncheckedSupervisorActions > 0) items.push({
      view: 'supervisorActions', icon: UserCheckIcon, title: `${plural(counts.uncheckedSupervisorActions, 'staff action')} to check`,
      detail: 'Done without approval, or a shift that closed by itself.', action: 'Check',
    });
    if (bills && bills.overdueCount + bills.dueNext7DaysCount + bills.missingDueDateCount > 0) {
      const rest = [
        bills.dueNext7DaysCount > 0 && `${bills.dueNext7DaysCount} due within 7 days (${formatMoneyWithCurrency(bills.dueNext7DaysPesewas)})`,
        bills.missingDueDateCount > 0 && `${bills.missingDueDateCount} with no due date`,
      ].filter(Boolean).join(' · ');
      items.push({
        view: 'reports', icon: FileClockIcon,
        title: bills.overdueCount > 0 ? `${plural(bills.overdueCount, 'bill')} overdue, ${formatMoneyWithCurrency(bills.overduePesewas)}` : 'Bills to pay',
        detail: rest || 'See Reports, Money, Bills owed.', action: 'Open reports',
      });
    }
  }
  return items;
}

export function HomeMenu({ cartItemCount, waiting, checkState, onNavigate, aside }: {
  /** Units in the unfinished cart; > 0 turns "Sell" into "Continue sale". */
  cartItemCount: number;
  waiting: WaitingItem[];
  /** An empty list only means "nothing waiting" once every count has arrived. */
  checkState: 'checking' | 'failed' | 'done';
  onNavigate: (view: ShellView) => void;
  /** The phone-joining card, when phones can join. */
  aside?: ReactNode;
}) {
  const words = useVocabulary();
  const continuing = cartItemCount > 0;
  return (
    <>
      <section aria-label="Main actions" className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => onNavigate('sale')}
          className="flex min-h-24 items-center gap-5 rounded-2xl bg-accent px-6 py-5 text-left text-ink transition-colors hover:bg-accent-light"
        >
          <ShoppingCartIcon aria-hidden="true" className="size-9 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-2xl font-semibold">{continuing ? 'Continue sale' : `Sell ${words.items}`}</span>
            <span className="block text-base">
              {continuing
                ? `${cartItemCount} ${cartItemCount === 1 ? 'item is' : 'items are'} waiting in the cart.`
                : `Find ${words.items}, add them to the cart, take payment.`}
            </span>
          </span>
          <span aria-hidden="true" className="hidden sm:inline-flex"><Kbd onAccent>F1</Kbd></span>
        </button>
        <div className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
          <Shortcut icon={ReceiptTextIcon} label="Recent sales" caption="Receipts, fix a sale" hot="F11" onClick={() => onNavigate('void')} />
          <Shortcut icon={UsersIcon} label="Customers" caption="Who owes, take a payment" hot="F6" onClick={() => onNavigate('customers')} />
          <Shortcut icon={BanknoteArrowUpIcon} label="Money out" caption="Expenses and drawings" hot="F2" onClick={() => onNavigate('moneyOut')} />
          <Shortcut icon={PackagePlusIcon} label="Receive stock" caption="Record a delivery" hot="F8" onClick={() => onNavigate('stock')} />
        </div>
      </section>

      <div className="flex flex-col items-start gap-4 @4xl:flex-row">
        <section aria-labelledby="home-waiting" className="panel w-full min-w-0 flex-1 overflow-hidden">
          <h2 id="home-waiting" className="px-5 py-4 text-lg font-semibold">Waiting for you</h2>
          {waiting.length > 0 && (
            <ul>
              {waiting.map(({ view, icon: Icon, title, detail, action }) => (
                <li key={view} className="flex items-center gap-4 border-t border-border px-5 py-3">
                  <Icon aria-hidden="true" className="size-6 shrink-0 text-warning" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-text-primary">{title}</span>
                    <span className="block text-sm text-text-secondary">{detail}</span>
                  </span>
                  <Button className="min-h-11" aria-label={`${action}: ${title}`} onClick={() => onNavigate(view)}>{action}</Button>
                </li>
              ))}
            </ul>
          )}
          {checkState === 'failed' ? (
            <p role="status" className="border-t border-border px-5 py-4 text-sm text-text-secondary">Some things couldn’t be checked. Look under More in the menu.</p>
          ) : waiting.length === 0 && (
            <p role="status" className="flex items-center gap-3 border-t border-border px-5 py-5 text-text-secondary">
              {checkState === 'done' && <CircleCheckIcon aria-hidden="true" className="size-6 shrink-0 text-success" />}
              {checkState === 'done' ? 'Nothing is waiting.' : 'Checking…'}
            </p>
          )}
        </section>
        {aside}
      </div>
    </>
  );
}

function Shortcut({ icon: Icon, label, caption, hot, onClick }: {
  icon: LucideIcon; label: string; caption: string; hot: string; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="panel flex min-h-28 flex-col items-start gap-3 p-4 text-left transition-colors hover:border-accent hover:bg-accent/5"
    >
      <span className="flex w-full items-center justify-between">
        <Icon aria-hidden="true" className="size-7 text-accent" />
        <span aria-hidden="true" className="hidden sm:inline-flex"><Kbd className="border-border text-text-tertiary">{hot}</Kbd></span>
      </span>
      <span>
        <span className={cn('block font-semibold text-text-primary', FRIENDLY_UI_ENABLED ? 'text-lg' : 'text-base')}>{label}</span>
        <span className="block text-sm text-text-secondary">{caption}</span>
      </span>
    </button>
  );
}
