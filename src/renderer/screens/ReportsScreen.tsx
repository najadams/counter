// ReportsScreen — five tabs, each answering one question:
//
//   Overview — how did we do?          Summary (KPI cards) · Charts
//   Sales    — what sold, to whom?     Sales · Customers · Prices
//   Stock    — what do I have?         Inventory valuation, days of supply
//   Profit   — am I making money?      By product (margin) · Whole shop (owner)
//   Money    — what can I spend, what do I owe?
//              Summary (MoneySummary) · Money in and out · What it's worth ·
//              Bills owed · Owner took out · Taxes · Risks (who the shop relies on,
//              what if). Owners only, except Taxes.
//
// Every report shares one date range (useReportRange). Each view loads its own
// data when first opened so we don't pay for queries nobody looks at.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../components/AppHeader';
import { OverviewTab } from './reports/OverviewTab';
import { SalesTab } from './reports/SalesTab';
import { GraphsTab, type ChartDrill } from './reports/GraphsTab';
import { MarginTab } from './reports/MarginTab';
import { InventoryTab } from './reports/InventoryTab';
import { DrawingsTab } from './reports/DrawingsTab';
import { PriceIntelligenceTab } from './reports/PriceIntelligenceTab';
import { CustomerIntelligenceTab } from './reports/CustomerIntelligenceTab';
import { TaxesTab } from './reports/TaxesTab';
import { OwnerManagementTab } from './reports/OwnerManagementTab';
import { StartTheBooksView } from './reports/StartTheBooksView';
import { counter } from '../lib/ipc';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { useSession } from '../store/session';
import { useReportAccess } from '../store/reportAccess';
import { Button } from '../components/ui/button';
import { NavTab } from '../components/ui/nav-tab';
import { Input } from '../components/ui/input';
import { Segmented } from '../components/ui/segmented';

type Tab = 'overview' | 'sales' | 'stock' | 'profit' | 'money';
type View =
  | 'summary' | 'charts'
  | 'sales' | 'customers' | 'prices'
  | 'stock'
  | 'margin' | 'pnl'
  | 'money' | 'cash' | 'position' | 'obligations' | 'drawings' | 'taxes' | 'risks'
  // Reached from the Start the books buttons, not from the page switch.
  | 'start-books';

const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview', sales: 'Sales', stock: 'Stock', profit: 'Profit', money: 'Money',
};

/** The views under each tab, the first is where the tab opens. */
function viewsFor(tab: Tab, owner: boolean): Array<{ value: View; label: string }> {
  switch (tab) {
    case 'overview': return [{ value: 'summary', label: 'Summary' }, { value: 'charts', label: 'Charts' }];
    case 'sales': return [
      { value: 'sales', label: 'Sales' }, { value: 'customers', label: 'Customers' }, { value: 'prices', label: 'Prices' },
    ];
    case 'stock': return [{ value: 'stock', label: 'Stock' }];
    case 'profit': return owner
      ? [{ value: 'margin', label: 'By product' }, { value: 'pnl', label: 'Whole shop' }]
      : [{ value: 'margin', label: 'By product' }];
    case 'money': return owner
      ? [
        { value: 'money', label: 'Summary' }, { value: 'cash', label: 'Money in and out' }, { value: 'position', label: 'What it\'s worth' },
        { value: 'obligations', label: 'Bills owed' }, { value: 'drawings', label: 'Owner took out' },
        { value: 'taxes', label: 'Taxes' }, { value: 'risks', label: 'Risks' },
      ]
      : [{ value: 'taxes', label: 'Taxes' }];
  }
}

interface Props {
  onExit: () => void;
  onOpenCustomers?: () => void;
  onOpenSummary?: () => void;
  onOpenStocktake?: () => void;
  onOpenSupplierPayments?: () => void;
  onOpenReorder?: () => void;
  /** A chart was clicked: go to the sales or the customer behind it. */
  onDrill?: (to: ChartDrill) => void;
  /** Open on Charts: coming back from what a chart opened. */
  startOnCharts?: boolean;
}

export default function ReportsScreen({
  onExit, onOpenCustomers, onOpenSummary, onOpenStocktake,
  onOpenSupplierPayments, onOpenReorder, onDrill, startOnCharts = false,
}: Props) {
  const [tab, setTabState] = useState<Tab>('overview');
  const [view, setView] = useState<View>(startOnCharts ? 'charts' : 'summary');
  const workerRole = useSession((state) => state.workerRole);
  const isOwner = workerRole === 'OWNER' || workerRole === 'FOUNDER';
  const accessToken = useReportAccess((state) => state.accessToken);
  const scopes = useReportAccess((state) => state.scopes);
  const ownerReports = isOwner && scopes.includes('OWNER');
  const views = viewsFor(tab, ownerReports);
  function setTab(next: Tab) {
    setTabState(next);
    setView(viewsFor(next, ownerReports)[0]!.value);
  }
  const idleExpiresAt = useReportAccess((state) => state.idleExpiresAt);
  const setUnlocked = useReportAccess((state) => state.unlock);
  const touchAccess = useReportAccess((state) => state.touch);
  const clearAccess = useReportAccess((state) => state.clear);
  const [pin, setPin] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const lastTouchSentAt = useRef(0);

  const lockReports = useCallback(async (reason: 'MANUAL' | 'IDLE') => {
    const token = useReportAccess.getState().accessToken;
    clearAccess();
    setPin('');
    if (token) await counter.reportsLock(token, reason);
  }, [clearAccess]);

  async function unlockReports(event: FormEvent) {
    event.preventDefault();
    if (pin.length < 4 || unlocking) return;
    setUnlocking(true);
    setAccessError(null);
    const result = await counter.reportsUnlock(pin);
    setUnlocking(false);
    setPin('');
    if (!result.success) {
      setAccessError(result.error);
      return;
    }
    setUnlocked(result.data.accessToken, result.data.scopes, result.data.idleExpiresAt);
  }

  const t = accessToken!;
  const openStartBooks = () => { setTabState('money'); setView('start-books'); };
  const tabContent = (
    <>
      {view === 'summary' && (
        <OverviewTab
          reportAccessToken={t}
          onOpenCustomers={onOpenCustomers}
          onOpenSummary={onOpenSummary}
          onOpenStocktake={onOpenStocktake}
          onOpenSupplierPayments={onOpenSupplierPayments}
          onOpenReorder={onOpenReorder}
        />
      )}
      {view === 'charts' && <GraphsTab reportAccessToken={t} onDrill={onDrill} />}
      {view === 'sales' && <SalesTab reportAccessToken={t} />}
      {view === 'customers' && <CustomerIntelligenceTab reportAccessToken={t} />}
      {view === 'prices' && <PriceIntelligenceTab reportAccessToken={t} />}
      {view === 'stock' && <InventoryTab reportAccessToken={t} />}
      {view === 'margin' && <MarginTab reportAccessToken={t} />}
      {view === 'pnl' && <OwnerManagementTab view="profit" reportAccessToken={t} onStartBooks={openStartBooks} />}
      {view === 'money' && <OwnerManagementTab view="summary" reportAccessToken={t} onStartBooks={openStartBooks} onOpenBills={() => setView('obligations')} />}
      {view === 'start-books' && (
        <StartTheBooksView reportAccessToken={t} onExit={() => setView('money')} onOpenStocktake={onOpenStocktake} />
      )}
      {view === 'cash' && <OwnerManagementTab view="cash" reportAccessToken={t} onStartBooks={openStartBooks} />}
      {view === 'position' && <OwnerManagementTab view="position" reportAccessToken={t} onStartBooks={openStartBooks} />}
      {view === 'obligations' && <OwnerManagementTab view="obligations" reportAccessToken={t} />}
      {view === 'drawings' && <DrawingsTab reportAccessToken={t} />}
      {view === 'taxes' && <TaxesTab reportAccessToken={t} />}
      {view === 'risks' && (
        <div className="flex flex-col gap-8">
          <OwnerManagementTab view="concentration" reportAccessToken={t} />
          <OwnerManagementTab view="downside" reportAccessToken={t} />
        </div>
      )}
    </>
  );
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F9' || e.key === 'Escape') { e.preventDefault(); onExit(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onExit]);

  useEffect(() => {
    if (!accessToken) return;
    let cancelled = false;
    void counter.reportsAccessStatus(accessToken).then((result) => {
      if (cancelled) return;
      if (!result.success || !result.data.unlocked || !result.data.idleExpiresAt) void lockReports('IDLE');
      else touchAccess(result.data.idleExpiresAt);
    });
    return () => { cancelled = true; };
  }, [accessToken, lockReports, touchAccess]);

  useEffect(() => {
    if (!accessToken || !idleExpiresAt) { setRemainingMs(0); return; }
    const tick = () => {
      const remaining = new Date(useReportAccess.getState().idleExpiresAt ?? 0).getTime() - Date.now();
      setRemainingMs(Math.max(0, remaining));
      if (remaining <= 0) void lockReports('IDLE');
    };
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [accessToken, idleExpiresAt, lockReports]);

  useEffect(() => {
    if (!accessToken) return;
    const activity = () => {
      const now = Date.now();
      if (now - lastTouchSentAt.current < 15_000) return;
      lastTouchSentAt.current = now;
      touchAccess(new Date(now + 5 * 60_000).toISOString());
      void counter.reportsTouch(accessToken).then((result) => {
        if (!result.success) clearAccess();
        else touchAccess(result.data.idleExpiresAt);
      });
    };
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    for (const event of events) window.addEventListener(event, activity, { capture: true, passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, activity, { capture: true });
    };
  }, [accessToken, clearAccess, touchAccess]);

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="Reports" onBack={onExit} />
      <main className="@container flex-1 max-w-7xl w-full mx-auto px-gutter py-6 flex flex-col gap-5">
        {!accessToken ? (
          <form onSubmit={(event) => void unlockReports(event)} className="panel max-w-xl p-6 sm:p-8 flex flex-col gap-5">
            <div>
              <div className="eyebrow">Protected workspace</div>
              <h1 className="text-2xl font-semibold mt-2">Unlock reports once</h1>
              <p className="text-text-secondary text-sm mt-2">Your report session locks after five minutes without keyboard, touch, pointer, or scroll activity.</p>
            </div>
            {accessError && <FeedbackBanner>{accessError}</FeedbackBanner>}
            <div className="flex flex-wrap gap-3">
              <Input className="max-w-44 text-lg font-mono" autoFocus type="password" inputMode="numeric" maxLength={6} value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Your PIN" />
              <Button variant="primary" type="submit" disabled={pin.length < 4 || unlocking}>
                {unlocking ? 'Unlocking…' : 'Unlock reports'}
              </Button>
            </div>
          </form>
        ) : <>
        <div className="panel p-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <nav aria-label="Reports" className="flex min-w-0 overflow-x-auto overflow-y-hidden">
              {(Object.keys(TAB_LABELS) as Tab[]).map((key) => (
                <TabBtn key={key} active={tab === key} onClick={() => setTab(key)}>{TAB_LABELS[key]}</TabBtn>
              ))}
            </nav>
            <div className="flex items-center gap-3">
              <span className="text-xs text-text-secondary">
                {remainingMs <= 60_000 ? `Locks in ${Math.max(1, Math.ceil(remainingMs / 1000))}s` : 'Locks after 5 minutes of inactivity'}
              </span>
              <Button variant="secondary" className="min-h-10" onClick={() => void lockReports('MANUAL')}>Lock now</Button>
            </div>
          </div>
          {views.length > 1 && (
            <div className="overflow-x-auto">
              <Segmented label={`${TAB_LABELS[tab]} views`} value={view} onChange={setView} options={views} />
            </div>
          )}
        </div>

        {tabContent}
        </>}
      </main>
    </div>
  );
}

function TabBtn({ active, onClick, children }: {
  active: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return <NavTab active={active} onClick={onClick}>{children}</NavTab>;
}
