// Shared top bar. Inside the app frame (AppShell) it is slim: the screen's
// title at the left, this screen's buttons, the shift and the worker at the
// right, and a menu button where the sidebar doesn't fit. The sidebar carries
// the brand and the way home, so only "Back to customers"-style buttons show.
// Before a shift is open there is no frame, and the header stands alone with
// the brand and a Home button, as described next.
//
// `onBack` adds the return button. Its label must describe where it goes:
// the default is "Home" (every HomeScreen child); callers that return
// somewhere else pass `backLabel` (e.g. "Back to customers"). F9 stays the
// keyboard shortcut either way — the screens own that handler.
//
// `actions` sits at the right, before the worker and shift (the sale
// screen's Help button).

import type { ReactNode } from 'react';
import { ArrowLeftIcon, MenuIcon } from 'lucide-react';
import { useSession } from '../store/session';
import { formatMoneyWithCurrency } from '../../shared/lib/money';
import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import { TaskIllustration } from './friendly/TaskIllustration';
import { Button } from './ui/button';
import { useAppShell } from './AppShell';

export function AppHeader({ subtitle, onBack, backLabel = 'Home', backDisabled = false, actions }: {
  subtitle?: string;
  onBack?: () => void;
  /** Where the return button goes. Defaults to "Home". */
  backLabel?: string;
  backDisabled?: boolean;
  /** Buttons for this screen, shown at the right of the header. */
  actions?: ReactNode;
}) {
  const worker = useSession((s) => s.workerName);
  const role = useSession((s) => s.workerRole);
  const shiftOpened = useSession((s) => s.shiftOpenedAt);
  const opening = useSession((s) => s.shiftOpeningCashPesewas);
  const goesHome = backLabel === 'Home';
  const shell = useAppShell();

  if (shell) {
    return (
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-border bg-bg-elevated px-gutter py-2 print:hidden">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="icon" className="size-11 min-h-11 shrink-0 lg:hidden" aria-label="Open menu" onClick={shell.openMenu} disabled={backDisabled}>
            <MenuIcon aria-hidden="true" className="size-6" />
          </Button>
          {onBack && !goesHome && (
            <Button className="min-h-10 shrink-0" onClick={onBack} disabled={backDisabled} title={`${backLabel} (F9)`}>
              <ArrowLeftIcon aria-hidden="true" className="size-4" />
              {backLabel}
            </Button>
          )}
          <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight text-text-primary first-letter:uppercase">{subtitle ?? 'Counter'}</h1>
        </div>
        <div className="flex items-center gap-x-5">
          {actions}
          {worker && shiftOpened && (
            <span className="hidden text-sm text-text-secondary md:inline">
              Shift open since <span className="tnum text-text-primary">{new Date(shiftOpened).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </span>
          )}
          {worker && (
            <span className="flex items-center gap-2.5 text-sm">
              <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-ink">{initials(worker)}</span>
              <span className="sr-only sm:not-sr-only">
                <span className="font-semibold text-text-primary">{worker}</span>
                {role && <span className="text-text-secondary"> · {role[0] + role.slice(1).toLowerCase()}</span>}
              </span>
            </span>
          )}
        </div>
      </header>
    );
  }

  if (FRIENDLY_UI_ENABLED) {
    return (
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border px-4 py-3 sm:px-8 bg-bg-surface">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              disabled={backDisabled}
              title={`${backLabel} (F9)`}
              className="flex items-center gap-3 shrink-0 min-h-14 rounded-2xl border-2 border-accent bg-bg-elevated text-text-primary pl-2 pr-4 py-1.5 text-xl font-semibold hover:bg-bg-deep"
            >
              {goesHome
                ? <TaskIllustration name="home" size={44} />
                : <ArrowLeftIcon aria-hidden="true" className="size-8 mx-1.5" />}
              <span>{backLabel}</span>
              <span aria-hidden className="hidden sm:inline-flex"><span className="kbd">F9</span></span>
            </button>
          )}
          <div className="flex flex-wrap items-baseline gap-3 min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight text-accent">Counter</h1>
            {subtitle && <span className="text-text-secondary text-lg first-letter:uppercase">{subtitle}</span>}
          </div>
        </div>
        {(worker || actions) && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-base">
            {actions}
            {worker && shiftOpened && (
              <span className="text-text-secondary">
                Shift open since <span className="text-text-primary tnum">{new Date(shiftOpened).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </span>
            )}
            {worker && (
              <span className="flex items-center gap-2 text-text-primary font-semibold">
                <TaskIllustration name="person" size={32} />
                {worker}
              </span>
            )}
          </div>
        )}
      </header>
    );
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-border px-5 py-3 sm:px-8 sm:py-5 bg-bg-surface">
      <div className="flex items-center gap-3 sm:gap-4 min-w-0">
        {onBack && (
          <Button size="sm" className="shrink-0 text-text-secondary"
            onClick={onBack}
              disabled={backDisabled}
            aria-label={goesHome ? 'Back to home' : backLabel}
            title={`${goesHome ? 'Back to home' : backLabel} (F9)`}>
            <ArrowLeftIcon aria-hidden="true" className="size-4" />
            <span className="hidden sm:inline">{goesHome ? 'Back' : backLabel}</span>
            <span className="kbd hidden sm:inline">F9</span>
          </Button>
        )}
        <div className="flex flex-wrap items-baseline gap-3 min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-accent">Counter</h1>
          {subtitle && <span className="text-text-tertiary text-sm">{subtitle}</span>}
        </div>
      </div>
      {(worker || actions) && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          {actions}
          {worker && shiftOpened && opening !== null && (
            <div className="flex items-baseline gap-2">
              <span className="text-text-secondary uppercase tracking-wider text-xs">Shift</span>
              <span className="font-mono tnum text-text-primary">
                opened {new Date(shiftOpened).toLocaleTimeString()} · {formatMoneyWithCurrency(opening)}
              </span>
            </div>
          )}
          {worker && (
            <div className="flex items-baseline gap-2">
              <span className="text-text-primary">{worker}</span>
              <span className="text-text-tertiary text-xs uppercase tracking-wider">{role}</span>
            </div>
          )}
        </div>
      )}
    </header>
  );
}

/** "Ama Mensah" -> "AM". */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
}
