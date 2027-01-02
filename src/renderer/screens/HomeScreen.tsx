// HomeScreen: lands here when a shift is open.
//   F1   Sale screen
//   F2   Cash drop modal
//   F3   Consumption (drink log)
//   F4   Stocktake
//   F5   Daily summary
//   F7   Breakage
//   F8   Stock receipt
//        Paper receipts
//   F10  Close shift
//   F11  Recent sales / void
//   F12  Settings

import { LogOutIcon } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { counter, isDesktopHost } from '../lib/ipc';
import { useShell } from '../store/shell';
import { useSession } from '../store/session';
import { AppHeader } from '../components/AppHeader';
import { AppShell, navGroups, type ShellView } from '../components/AppShell';
import { BackupHealthBanner } from '../components/BackupHealthBanner';
import { SyncHealthBanner } from '../components/SyncHealthBanner';
import { UpdateBanner } from '../components/UpdateBanner';
import { ActivationHealthBanner } from '../components/ActivationHealthBanner';
import { formatMoney, formatMoneyWithCurrency, parseCedisToPesewas } from '../../shared/lib/money';
import type {
  ShiftCloseBackupResult, AccessInfoResponse, ManagementHomeWarningsResponse, MoneyMoveRow,
} from '../../shared/types/ipc';
import SaleScreen from './SaleScreen';
import VoidSaleScreen from './VoidSaleScreen';
import PendingOrdersScreen from './PendingOrdersScreen';
import BreakageScreen from './BreakageScreen';
import ConsumptionScreen from './ConsumptionScreen';
import StockReceiveScreen from './StockReceiveScreen';
import SettingsScreen, { type SettingsPage } from './SettingsScreen';
import StocktakeScreen from './StocktakeScreen';
import DailySummaryScreen from './DailySummaryScreen';
import CustomersScreen from './CustomersScreen';
import ReportsScreen from './ReportsScreen';
import type { ChartDrill } from './reports/GraphsTab';
import MoneyOutScreen from './MoneyOutScreen';
import PaperReceiptsScreen from './PaperReceiptsScreen';
import VoidApprovalsScreen from './VoidApprovalsScreen';
import VarianceCasesScreen from './VarianceCasesScreen';
import StockReceiptApprovalsScreen from './StockReceiptApprovalsScreen';
import SupervisorActionsScreen from './SupervisorActionsScreen';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { IntelligenceBriefPanel } from '../components/IntelligenceBriefPanel';
import IntelligenceScreen from './IntelligenceScreen';
import { useCart } from '../store/cart';
import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import { HomeMenu, waitingItems, type HomeCounts } from '../components/HomeMenu';
import { NumberPad } from '../components/friendly/NumberPad';
import { TaskIllustration } from '../components/friendly/TaskIllustration';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { useVocabulary } from '../store/business';


type CountName = 'voids' | 'deposits' | 'stock' | 'staff' | 'variance' | 'bills' | 'orders';

export default function HomeScreen({ onReactivate }: { onReactivate?: () => void } = {}) {
  const words = useVocabulary();
  const shiftId = useSession((s) => s.shiftId);
  const opening = useSession((s) => s.shiftOpeningCashPesewas);
  const clearShift = useSession((s) => s.clearShift);
  const logout = useSession((s) => s.logout);
  const workerRole = useSession((s) => s.workerRole);

  const [view, setView] = useState<ShellView>('home');
  // Bumped by the sidebar, so choosing the screen you are on starts it afresh
  // (from a customer's page back to the list, say).
  const [visit, setVisit] = useState(0);
  // What a chart opened (a day's sales, a customer). Its Back returns to the
  // charts; going anywhere else forgets it.
  const [drill, setDrill] = useState<ChartDrill | null>(null);
  // Which Settings page opens next (Reports links straight to one).
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('workers');
  const [closing, setClosing] = useState(false);
  const [step, setStep] = useState<'idle' | 'count' | 'reconciled'>('idle');
  const [pendingReprints, setPendingReprints] = useState<Array<{ id: string; saleId: string; saleTotalPesewas: number; reason: string }>>([]);
  const [reprintAck, setReprintAck] = useState(false);
  const [pendingOrderCount, setPendingOrderCount] = useState(0);
  const [oldestOrderAt, setOldestOrderAt] = useState<string | null>(null);
  // Which counts have arrived. Until they all have, zero means "not known yet".
  const [checks, setChecks] = useState<Partial<Record<CountName, 'ok' | 'failed'>>>({});
  const noteCheck = (name: CountName, ok: boolean) => setChecks((prev) => {
    const next = ok || prev[name] === 'ok' ? 'ok' : 'failed';
    return prev[name] === next ? prev : { ...prev, [name]: next };
  });
  const [obligationWarnings, setObligationWarnings] = useState<ManagementHomeWarningsResponse | null>(null);
  const [voidCounts, setVoidCounts] = useState({ minePendingCount: 0, reviewablePendingCount: 0, currentShiftPendingCount: 0 });
  const [varianceCounts, setVarianceCounts] = useState({ openCount: 0, overdueCount: 0, unresolvedPesewas: 0 });
  const [stockRequestCounts, setStockRequestCounts] = useState({ minePendingCount: 0, reviewablePendingCount: 0 });
  const isSenior = workerRole === 'SUPERVISOR' || workerRole === 'OWNER' || workerRole === 'FOUNDER';
  const isOwner = workerRole === 'OWNER' || workerRole === 'FOUNDER';
  // Supervisors' direct voids, edits and deliveries the owner hasn't checked.
  const [uncheckedSupervisorActions, setUncheckedSupervisorActions] = useState(0);
  const [deposits, setDeposits] = useState<MoneyMoveRow[]>([]);
  // The cart store outlives SaleScreen, so leaving for home keeps an unfinished
  // sale. The Friendly menu offers "Continue sale" while lines remain.
  const cartItemCount = useCart((s) => s.lines.reduce((n, l) => n + l.quantity, 0));

  useEffect(() => {
    let cancelled = false;
    async function refreshVoidCounts() {
      const result = await counter.saleVoidRequestPendingCount();
      if (cancelled) return;
      noteCheck('voids', result.success);
      if (result.success) setVoidCounts(result.data);
    }
    void refreshVoidCounts();
    const interval = window.setInterval(() => void refreshVoidCounts(), 10_000);
    const onFocus = () => void refreshVoidCounts();
    window.addEventListener('focus', onFocus);
    return () => { cancelled = true; window.clearInterval(interval); window.removeEventListener('focus', onFocus); };
  }, [view]);

  useEffect(() => {
    let cancelled = false;
    async function refresh() { const result = await counter.stockReceiptRequestPendingCount(); if (cancelled) return; noteCheck('stock', result.success); if (result.success) setStockRequestCounts(result.data); }
    void refresh(); const interval = window.setInterval(() => void refresh(), 10_000);
    const onFocus = () => void refresh(); window.addEventListener('focus', onFocus);
    return () => { cancelled = true; window.clearInterval(interval); window.removeEventListener('focus', onFocus); };
  }, [view]);

  useEffect(() => {
    if (!isSenior) return;
    let cancelled = false;
    async function refresh() { const result = await counter.moneyOnTheWay(); if (cancelled) return; noteCheck('deposits', result.success); if (result.success) setDeposits(result.data.moves); }
    void refresh(); const interval = window.setInterval(() => void refresh(), 10_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [isSenior, view]);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    async function refresh() { const result = await counter.directActionUncheckedCount(); if (cancelled) return; noteCheck('staff', result.success); if (result.success) setUncheckedSupervisorActions(result.data.count); }
    void refresh(); const interval = window.setInterval(() => void refresh(), 10_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [isOwner, view]);

  useEffect(() => {
    if (!isSenior) return;
    let cancelled = false;
    async function refresh() { const result = await counter.varianceCasePendingCount(); if (cancelled) return; noteCheck('variance', result.success); if (result.success) setVarianceCounts(result.data); }
    void refresh(); const interval = window.setInterval(() => void refresh(), 10_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [isSenior, view]);

  useEffect(() => {
    if (workerRole !== 'OWNER' && workerRole !== 'FOUNDER') return;
    let cancelled = false;
    async function refresh() {
      const result = await counter.managementHomeWarnings();
      if (cancelled) return;
      noteCheck('bills', result.success);
      if (result.success) setObligationWarnings(result.data);
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 60_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [workerRole, view]);

  // Polled rather than pushed — the pull worker writes pending_orders in the
  // background on its own interval; this just reflects whatever landed since
  // the last check. 20s matches PendingOrdersScreen's own poll so the count
  // on the menu button doesn't visibly lag the screen you'd land on.
  useEffect(() => {
    let cancelled = false;
    async function refreshPendingOrderCount() {
      const r = await counter.pendingOrdersList();
      if (cancelled) return;
      noteCheck('orders', r.success);
      if (!r.success) return;
      setPendingOrderCount(r.data.orders.length);
      setOldestOrderAt(r.data.orders.reduce<string | null>((min, o) => (min === null || o.receivedAt < min ? o.receivedAt : min), null));
    }
    void refreshPendingOrderCount();
    const interval = window.setInterval(() => void refreshPendingOrderCount(), 20_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [view]);

  // Reset the "close anyway" acknowledgement whenever the pending list
  // changes — a successful reprint or discard alters the count, and the
  // user should re-affirm against the new state rather than coast on a
  // stale checkbox.
  useEffect(() => {
    setReprintAck(false);
  }, [pendingReprints.length]);

  async function refreshReprints() {
    const r = await counter.listPendingReprints();
    if (r.success) {
      setPendingReprints(r.data.reprints.map((x) => ({
        id: x.id, saleId: x.saleId, saleTotalPesewas: x.saleTotalPesewas, reason: x.reason,
      })));
    }
  }

  // When we open the count step, refresh the reprint list. Doing it here keeps
  // the call cheap (one query) and avoids polling.
  useEffect(() => {
    if (step === 'count') void refreshReprints();
  }, [step]);

  async function retryOneReprint(id: string) {
    const r = await counter.retryReprint({ reprintId: id });
    if (r.success && r.data.printed) await refreshReprints();
  }
  async function discardOneReprint(id: string) {
    const reason = prompt('Discard reason (logged):') ?? '';
    if (!reason.trim()) return;
    const r = await counter.discardReprint({ reprintId: id, reason: reason.trim() });
    if (r.success) await refreshReprints();
  }
  const [counted, setCounted] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reconciled, setReconciled] = useState<{
    countedPesewas: number; expectedPesewas: number; variancePesewas: number;
    totalSalesPesewas: number; totalBreakageValuePesewas: number;
    backup: ShiftCloseBackupResult;
  } | null>(null);
  // Cashier must acknowledge a failed backup before the reconciled screen
  // can be dismissed — see the red banner below.
  const [backupAcked, setBackupAcked] = useState(false);

  useEffect(() => {
    if (view !== 'home' || step !== 'idle') return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F1') { e.preventDefault(); setView('sale'); }
      else if (e.key === 'F2') { e.preventDefault(); setView('moneyOut'); }
      else if (e.key === 'F3') { e.preventDefault(); setView('consumption'); }
      else if (e.key === 'F4') { e.preventDefault(); setView('stocktake'); }
      else if (e.key === 'F5') { e.preventDefault(); setView('summary'); }
      else if (e.key === 'F6') { e.preventDefault(); setView('customers'); }
      else if (e.key === 'F7') { e.preventDefault(); setView('breakage'); }
      else if (e.key === 'F8') { e.preventDefault(); setView('stock'); }
      // No hot key: F9 is reserved everywhere in this app as "back to home"
      // from a child screen (see PendingOrdersScreen and every sibling) —
      // Home's own keydown listener stays mounted underneath a child screen,
      // so binding F9 here too would race the child's own F9 "back" handler.
      else if (e.key === 'F10') { e.preventDefault(); setStep('count'); setError(null); }
      else if (e.key === 'F11') { e.preventDefault(); setView('void'); }
      else if (e.key === 'F12') { e.preventDefault(); setView('settings'); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, step]);

  // This shift may have been closed elsewhere: by itself at closing time, or by
  // the owner. Leave for Open shift then (the cart is kept), but never while
  // this screen is closing it, or a screen is saving or holds typed work.
  const shiftClosingHere = step !== 'idle' || closing;
  useEffect(() => {
    if (!shiftId || shiftClosingHere) return;
    let cancelled = false;
    async function check() {
      const r = await counter.getOpenShift();
      if (cancelled || !r?.success || r.data.open) return;
      if (useShell.getState().guard) return;
      clearShift();
    }
    const interval = window.setInterval(() => void check(), 60_000);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => { cancelled = true; window.clearInterval(interval); window.removeEventListener('focus', onFocus); };
  }, [shiftId, shiftClosingHere, clearShift]);

  function goTo(next: ShellView) {
    setSettingsPage('workers');
    setDrill(null);
    setStep('idle'); setCounted(''); setError(null);
    setView(next);
    setVisit((n) => n + 1);
  }
  function startClosing() {
    setDrill(null);
    setView('home'); setStep('count'); setError(null);
  }
  const counts: HomeCounts = {
    pendingOrders: pendingOrderCount,
    oldestOrderAt,
    myVoidRequests: voidCounts.minePendingCount,
    reviewableVoidRequests: voidCounts.reviewablePendingCount,
    myStockRequests: stockRequestCounts.minePendingCount,
    reviewableStockRequests: stockRequestCounts.reviewablePendingCount,
    openVarianceCases: varianceCounts.openCount,
    overdueVarianceCases: varianceCounts.overdueCount,
    unresolvedVariancePesewas: varianceCounts.unresolvedPesewas,
    uncheckedSupervisorActions,
    depositsToConfirm: deposits.length,
    depositsToConfirmPesewas: deposits.reduce((sum, move) => sum + move.amountPesewas, 0),
    oldestDepositAt: deposits[0]?.occurredAt ?? null,
  };
  const needed: CountName[] = ['orders', 'voids', 'stock', ...(isSenior ? ['variance' as const, 'deposits' as const] : []), ...(isOwner ? ['staff' as const, 'bills' as const] : [])];
  const checkState = needed.some((n) => checks[n] === 'failed') ? 'failed' : needed.every((n) => checks[n]) ? 'done' : 'checking';
  const shell = (content: ReactNode) => (
    <AppShell
      view={view}
      groups={navGroups({
        isSenior, isOwner, words, continuing: cartItemCount > 0,
        counts,
      })}
      onNavigate={goTo}
      onCloseShift={startClosing}
      closingShift={view === 'home' && step !== 'idle'}
      // The count is being saved, or the result still has to be read and accepted.
      locked={closing || step === 'reconciled'}
    >
      <Fragment key={`${view}-${visit}`}>{content}</Fragment>
    </AppShell>
  );

  if (view === 'sale') return shell(<SaleScreen onExit={() => setView('home')} />);
  if (view === 'void' && drill?.kind === 'sales') return shell(
    <VoidSaleScreen
      startWith={{ from: drill.from, to: drill.to, query: drill.query }}
      backLabel="Back to reports"
      onExit={() => setView('reports')}
      onDuplicate={() => goTo('sale')}
      onEdit={() => goTo('sale')}
    />,
  );
  if (view === 'customers' && drill?.kind === 'customer') return shell(
    <CustomersScreen startWith={drill.customerId} backLabel="Back to reports" onExit={() => setView('reports')} />,
  );
  if (view === 'void') return shell(<VoidSaleScreen onExit={() => setView('home')} onDuplicate={() => setView('sale')} onEdit={() => setView('sale')} />);
  if (view === 'voidApprovals') return shell(<VoidApprovalsScreen onExit={() => setView('home')} />);
  if (view === 'supervisorActions') return shell(<SupervisorActionsScreen onExit={() => setView('home')} />);
  if (view === 'varianceCases') return shell(<VarianceCasesScreen onExit={() => setView('home')} />);
  if (view === 'stockApprovals') return shell(<StockReceiptApprovalsScreen onExit={() => setView('home')} />);
  if (view === 'breakage') return shell(<BreakageScreen onExit={() => setView('home')} />);
  if (view === 'consumption') return shell(<ConsumptionScreen onExit={() => setView('home')} />);
  if (view === 'stock') return shell(<StockReceiveScreen onExit={() => setView('home')} />);
  if (view === 'settings') return shell(<SettingsScreen onExit={() => { setView('home'); setSettingsPage('workers'); }} initialPage={settingsPage} />);
  if (view === 'stocktake') return shell(<StocktakeScreen onExit={() => setView('home')} />);
  if (view === 'summary') return shell(<DailySummaryScreen onExit={() => setView('home')} />);
  if (view === 'customers') return shell(<CustomersScreen onExit={() => setView('home')} />);
  if (view === 'intelligence') return shell(<IntelligenceScreen onExit={() => setView('home')} onNavigate={(destination) => {
    setView(destination === 'variance' ? 'varianceCases' : destination);
  }} />);
  if (view === 'moneyOut' && shiftId) return shell(<MoneyOutScreen shiftId={shiftId} onExit={() => setView('home')} />);
  if (view === 'paperReceipts') {
    return shell(<PaperReceiptsScreen onExit={() => setView('home')} onOpenAtTill={() => setView('sale')} />);
  }
  if (view === 'pendingOrders') {
    return shell(
      <PendingOrdersScreen
        onExit={() => setView('home')}
        onAccept={() => setView('sale')}
      />
    );
  }
  if (view === 'reports') return shell(
    <ReportsScreen
      startOnCharts={drill !== null}
      onDrill={(to) => { setDrill(to); setView(to.kind === 'sales' ? 'void' : 'customers'); }}
      onExit={() => goTo('home')}
      onOpenCustomers={() => goTo('customers')}
      onOpenSummary={() => setView('summary')}
      onOpenStocktake={() => setView('stocktake')}
      onOpenSupplierPayments={() => { setSettingsPage('supplier-pay'); setView('settings'); }}
      onOpenReorder={() => { setSettingsPage('reorder'); setView('settings'); }}
    />
  );

  async function submitCountAndClose() {
    if (!shiftId) return;
    const pesewas = parseCedisToPesewas(counted);
    if (pesewas === null) { setError('Enter a non-negative number with up to 2 decimals.'); return; }
    setClosing(true); setError(null);
    const sub = await counter.submitClosingCount(shiftId, pesewas);
    if (!sub.success) { setError(sub.error); setClosing(false); return; }
    const close = await counter.closeShift(shiftId);
    setClosing(false);
    if (!close.success) { setError(close.error); return; }
    setReconciled(close.data); setStep('reconciled');
  }
  function finishReconciled() {
    setReconciled(null); setBackupAcked(false); setStep('idle'); setCounted(''); clearShift();
  }

  return shell(
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle={step === 'idle' ? 'Home' : 'Close shift'} />
      <main className={`@container flex-1 ${step === 'idle' ? 'max-w-6xl' : 'max-w-4xl'} w-full mx-auto px-gutter py-6 flex flex-col gap-section`}>
        {step === 'idle' && (
          <>
            <BackupHealthBanner />
            <SyncHealthBanner />
            <ActivationHealthBanner onReactivate={onReactivate} />
            {isSenior && <UpdateBanner />}
            <HomeMenu
              cartItemCount={cartItemCount}
              waiting={waitingItems({ isSenior, isOwner, counts, bills: obligationWarnings })}
              checkState={checkState}
              onNavigate={setView}
              aside={<LanJoinCard />}
            />
            {isSenior && <IntelligenceBriefPanel onOpen={() => setView('intelligence')} />}

            <div className="mt-auto pt-5 flex flex-wrap gap-3 justify-between items-center">
              <Button size={FRIENDLY_UI_ENABLED ? 'lg' : 'md'} onClick={() => void logout()}><LogOutIcon aria-hidden="true" />Sign out</Button>
              {opening !== null && (
                <span className={FRIENDLY_UI_ENABLED ? 'text-text-secondary text-base' : 'text-text-secondary text-sm'}>{FRIENDLY_UI_ENABLED ? 'Money in drawer at start' : 'Opening cash'}: {formatMoneyWithCurrency(opening)}</span>
              )}
            </div>
          </>
        )}

        {step === 'count' && (
          <div className="flex flex-col gap-4">
            {voidCounts.currentShiftPendingCount > 0 && (
              <div className="notice notice-warning">
                <div className="font-semibold">Unresolved void requests block this shift from closing</div>
                <p className="text-xs mt-1">Resolve or withdraw every request first. Sales and expected cash remain unchanged while requests are pending.</p>
                <Button variant="secondary" className="mt-3" onClick={() => setView(isSenior ? 'voidApprovals' : 'void')}>{isSenior ? 'Review requests' : 'View my requests'}</Button>
              </div>
            )}
            {pendingReprints.length > 0 && (
              <div className="bg-warning/10 border border-warning rounded p-4 space-y-2">
                <div className="text-warning font-semibold">
                  {pendingReprints.length} receipt(s) still queued from this shift
                </div>
                <div className="text-xs text-text-secondary">
                  Print or discard them before closing — otherwise they hang
                  over into the next shift and the cashier may forget which
                  customer they belonged to.
                </div>
                <ul className="text-sm">
                  {pendingReprints.map((r) => (
                    <li key={r.id} className="flex items-center gap-2 py-1">
                      <span className="font-mono text-xs">#{r.saleId.slice(-6)}</span>
                      <span className="font-mono">{formatMoneyWithCurrency(r.saleTotalPesewas)}</span>
                      <span className="text-text-tertiary text-xs flex-1">{r.reason}</span>
                      <Button size="sm" onClick={() => void retryOneReprint(r.id)}>
                        Print now
                      </Button>
                      <Button variant="danger" size="sm" onClick={() => void discardOneReprint(r.id)}>
                        Discard
                      </Button>
                    </li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 text-sm pt-2 border-t border-warning/30">
                  <input type="checkbox" checked={reprintAck} onChange={(e) => setReprintAck(e.target.checked)} />
                  Close anyway. I accept that {pendingReprints.length} receipt(s) are still pending.
                </label>
              </div>
            )}
            {FRIENDLY_UI_ENABLED ? (
              <section className="panel p-5 sm:p-8 flex flex-col gap-5">
                <div className="flex items-center gap-4">
                  <TaskIllustration name="close-shift" size={72} />
                  <div>
                    <h2 className="text-3xl font-semibold">Close shift</h2>
                    <p className="text-xl text-text-secondary mt-1">Count the money in the drawer. Enter the amount.</p>
                  </div>
                </div>
                <label htmlFor="friendly-closing-count" className="text-lg font-semibold">Money in the drawer (GHS)</label>
                <Input className="border-2 rounded-xl text-5xl font-mono tnum text-right h-auto py-4 px-5" id="friendly-closing-count" type="text" inputMode="decimal" autoFocus value={counted}
                  onChange={(e) => setCounted(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void submitCountAndClose(); }}
                  disabled={closing} placeholder="0.00" />
                <p className="text-lg text-text-secondary">You will see the expected amount after you confirm.</p>
                <div className="max-w-md w-full self-center">
                  <NumberPad label="Cash count number pad" value={counted} onChange={setCounted} allowDecimal disabled={closing} />
                </div>
                <div className="grid grid-cols-1 @xl:grid-cols-2 gap-3">
                  <Button size="xl" className="min-h-16 rounded-xl border-2 text-xl" type="button" onClick={() => { setStep('idle'); setCounted(''); setError(null); }}>Cancel</Button>
                  <Button variant="primary" size="xl" className="min-h-16 rounded-xl text-xl" type="button" onClick={() => void submitCountAndClose()}
                    disabled={closing || voidCounts.currentShiftPendingCount > 0 || (pendingReprints.length > 0 && !reprintAck)}
                    title={pendingReprints.length > 0 && !reprintAck ? 'Resolve pending receipts or acknowledge first' : ''}>
                    {closing ? 'Checking the count…' : 'Confirm count'}
                  </Button>
                </div>
              </section>
            ) : (
            <>
            <h2 className="text-base font-semibold text-text-primary">Closing cash count (blind)</h2>
            <p className="text-text-tertiary text-sm">
              Count the cash in the till. Type the total. You will not see the expected amount until you confirm — invariant 9.
            </p>
            <div className="flex items-baseline gap-3">
              <span className="text-text-secondary text-xl">GHS</span>
              <Input className="flex-1 text-4xl font-mono tnum text-right h-auto py-4 px-5" type="text" inputMode="decimal" autoFocus value={counted}
                onChange={(e) => setCounted(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitCountAndClose(); }}
                disabled={closing} placeholder="0.00" />
            </div>
            <div className="flex gap-3">
              <Button size="lg" onClick={() => { setStep('idle'); setCounted(''); setError(null); }}>Cancel</Button>
              <Button variant="primary" size="lg" onClick={() => void submitCountAndClose()}
                disabled={closing || voidCounts.currentShiftPendingCount > 0 || (pendingReprints.length > 0 && !reprintAck)}
                title={pendingReprints.length > 0 && !reprintAck ? 'Resolve pending receipts or acknowledge first' : ''}>
                {closing ? 'Reconciling…' : 'Confirm count'}
              </Button>
            </div>
            </>
            )}
            {error && <FeedbackBanner>{error}</FeedbackBanner>}
          </div>
        )}

        {step === 'reconciled' && reconciled && (
          <div className="flex flex-col gap-4">
            <h2 className={FRIENDLY_UI_ENABLED ? "text-3xl font-semibold" : "text-text-secondary text-sm"}>{FRIENDLY_UI_ENABLED ? "Shift closed" : "Reconciliation"}</h2>
            <div className="panel divide-y divide-border">
              <Row label="Counted"  value={formatMoneyWithCurrency(reconciled.countedPesewas)} />
              <Row label="Expected" value={formatMoneyWithCurrency(reconciled.expectedPesewas)} />
              <Row label="Variance"
                value={`${reconciled.variancePesewas >= 0 ? '+' : ''}${formatMoney(reconciled.variancePesewas)}`}
                tone={reconciled.variancePesewas === 0 ? 'ok' : reconciled.variancePesewas > 0 ? 'warn' : 'bad'} />
              <Row label="Total sales" value={formatMoneyWithCurrency(reconciled.totalSalesPesewas)} />
              <Row label="Breakage value" value={formatMoneyWithCurrency(reconciled.totalBreakageValuePesewas)} />
            </div>

            <BackupResultBlock backup={reconciled.backup} acked={backupAcked} onAck={() => setBackupAcked(true)} />

            <Button variant="primary" size="lg" className="self-start" onClick={finishReconciled}
              disabled={reconciled.backup.ran && reconciled.backup.ok === false && !backupAcked}>Done</Button>
          </div>
        )}
      </main>

    </div>
  );
}


function BackupResultBlock({
  backup,
  acked,
  onAck,
}: {
  backup: ShiftCloseBackupResult;
  acked: boolean;
  onAck: () => void;
}) {
  // Silent on the skip paths — backup doesn't need to advertise itself
  // every time the cashier closes a mid-day shift. The home-screen
  // BackupHealthBanner is the long-term feedback channel.
  if (!backup.ran) return null;

  if (backup.ok) {
    const dest = backup.dbDest ?? '';
    const fname = dest.split(/[\\/]/).pop() ?? dest;
    const size = backup.sizeBytes ? formatBytes(backup.sizeBytes) : '';
    if (backup.fellBackToDefault) {
      return (
        <div className="rounded-lg border border-warning bg-warning/10 text-warning px-4 py-3 text-sm space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="font-semibold">Backup saved locally — configured target was unavailable</div>
            {backup.dbDest && <RevealLink path={backup.dbDest} />}
          </div>
          <div className="text-xs text-text-secondary break-all">{fname}{size ? ' \u00b7 ' + size : ''}</div>
          <div className="text-xs text-text-secondary">Plug your USB stick in (or restore the network share) and the next backup will land there again. Today's data is safe in {FRIENDLY_UI_ENABLED ? '~/CounterFriendlyBackups' : '~/CounterBackups'}.</div>
        </div>
      );
    }
    return (
      <div className="rounded-lg border border-success bg-success/10 text-success px-4 py-3 text-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold">Backup saved</div>
          {backup.dbDest && <RevealLink path={backup.dbDest} />}
        </div>
        <div className="text-xs text-text-secondary mt-1 break-all">{fname}{size ? ' \u00b7 ' + size : ''}</div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-danger bg-danger/10 text-danger px-4 py-3 text-sm space-y-2">
      <div className="font-semibold">Backup failed — shift is closed but no off-site copy was written</div>
      <div className="text-xs text-text-secondary">{backup.error ?? 'Unknown error.'}</div>
      <div className="text-xs text-text-secondary">
        The shift cash reconciliation is already saved. Resolve the backup
        target (USB plugged in? disk full?) and run <code>npm run backup</code> manually,
        or wait for the nightly job to retry.
      </div>
      {!acked && (
        <Button variant="danger" size="sm" onClick={onAck}>
          Acknowledge & continue
        </Button>
      )}
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}


function RevealLink({ path }: { path: string }) {
  const label = /Mac|iPhone|iPad/.test(
    typeof navigator === 'undefined' ? '' : (navigator.platform || navigator.userAgent),
  ) ? 'Show in Finder' : 'Show in file browser';
  return (
    <Button variant="link" className="text-text-secondary hover:text-text-primary text-xs"
      onClick={() => { void counter.backupRevealTarget(path); }}>
      {label}
    </Button>
  );
}

// Shown only on the desktop host, and only when the embedded server is bound
// to the LAN. Cashiers scan it to open the till on a phone/tablet on the same
// wi-fi — no typing an IP. Prefers the stable counter.local name as the label
// but encodes the IP URL, which always resolves even where mDNS doesn't.
function LanJoinCard() {
  const [access, setAccess] = useState<AccessInfoResponse | null>(null);
  useEffect(() => {
    if (!isDesktopHost) return;
    let alive = true;
    void counter.getAccessInfo().then((r) => { if (alive && r.success) setAccess(r.data); });
    return () => { alive = false; };
  }, []);
  if (!isDesktopHost || !access || !access.exposed || access.urls.length === 0) return null;
  const joinUrl = access.urls[0]!; // length checked above
  return (
    <section aria-labelledby="home-phone" className="panel flex w-full items-center gap-4 p-5 @4xl:w-72 @4xl:flex-col @4xl:items-start">
      <div className="shrink-0 rounded-lg bg-white p-2"><QRCodeSVG value={joinUrl} size={96} /></div>
      <div className="min-w-0">
        <h2 id="home-phone" className="text-lg font-semibold">Sell from a phone</h2>
        <p className="mt-1 text-sm text-text-secondary">Join the shop wi-fi, then scan the code or open this address.</p>
        <p className="mt-2 font-mono text-sm font-semibold break-all text-text-primary">{access.mdnsUrl ?? joinUrl}</p>
      </div>
    </section>
  );
}

function Row({ label, value, tone = 'ok' }: { label: string; value: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const c = tone === 'bad' ? 'text-danger' : tone === 'warn' ? 'text-warning' : 'text-text-primary';
  return (
    <div className="flex items-center justify-between px-6 py-4">
      <span className="text-text-secondary text-sm">{label}</span>
      <span className={`font-mono tnum text-lg ${c}`}>{value}</span>
    </div>
  );
}
