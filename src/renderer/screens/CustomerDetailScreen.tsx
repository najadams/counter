// CustomerDetailScreen: balance + utilization + open sales (aging) + history.

import { useEffect, useState } from 'react';
import { counter } from '../lib/ipc';
import { AppHeader } from '../components/AppHeader';
import { CustomerStatementModal } from '../components/CustomerStatementModal';
import { PriceOverridesModal } from '../components/PriceOverridesModal';
import { CustomerReturnModal } from '../components/CustomerReturnModal';
import { ReceiptPrintModal } from '../components/ReceiptPrintModal';
import type { SaleReceipt } from '../../shared/lib/receipt';
import { formatMoney, formatMoneyWithCurrency } from '../../shared/lib/money';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { CustomerEditModal } from '../components/CustomerEditModal';
import { useSession } from '../store/session';
import { Button } from '../components/ui/button';
import { NavTab } from '../components/ui/nav-tab';
import { CustomerBuysPanel } from '../components/CustomerBuysPanel';
import { DebtFollowUpForm } from '../components/DebtFollowUpForm';
import { DebtReminderDialog } from '../components/DebtReminderDialog';
import { NativeSelect } from '../components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';

interface Overview {
  id: string; displayName: string; phone: string; customerType: string;
  alternatePhone: string | null; businessName: string | null; locationDescription: string | null;
  cashOnly: boolean;
  creditLimitPesewas: number; creditTermsDays: number;
  preferredChannel: 'WALK_IN' | 'WHOLESALE' | 'ROUTE' | null; notes: string | null;
  cachedBalancePesewas: number; trueBalancePesewas: number; driftPesewas: number;
  blocked: boolean; blockedReason: string | null;
  utilizationBps: number;
  ageOfOldestUnpaidDays: number | null;
  agingBuckets: { bucket0_30: number; bucket31_60: number; bucket61_90: number; bucket90_plus: number };
  recentSales: Array<{ id: string; createdAt: string; totalPesewas: number; creditPesewas: number; amountOutstandingPesewas: number; voided: boolean }>;
  recentPayments: Array<{ id: string; receivedAt: string; amountPesewas: number; paymentMethod: string; paymentReference: string | null }>;
}
type DebtStatus = 'CURRENT' | 'OVERDUE' | 'PROMISED' | 'RECOVERABLE' | 'DOUBTFUL' | 'DEAD';
type ContactMethod = 'CALL' | 'WHATSAPP' | 'VISIT' | 'IN_PERSON' | 'SMS' | 'OTHER';
type FollowupOutcome = 'NO_ANSWER' | 'PROMISED_TO_PAY' | 'PART_PAID' | 'DISPUTED' | 'REFUSED' | 'REMINDER_SENT' | 'OTHER';
interface OpenSale {
  saleId: string; createdAt: string; totalPesewas: number; creditPesewas: number;
  paidPesewas: number; outstandingPesewas: number; ageDays: number;
  dueDate: string | null; daysOverdue: number | null; debtStatus: DebtStatus;
}
interface DebtCollection {
  customerId: string;
  totalOutstandingPesewas: number;
  oldestOverdueDays: number | null;
  openSales: Array<{
    saleId: string; customerId: string; customerName: string; phone: string;
    createdAt: string; totalPesewas: number; creditPesewas: number; paidPesewas: number;
    outstandingPesewas: number; dueDate: string | null; daysOverdue: number | null;
    debtStatus: DebtStatus; cashOnly: boolean; creditLimitPesewas: number;
    lastFollowUpAt: string | null; nextFollowUpAt: string | null;
    openPromise: { id: string; promisedAmountPesewas: number; promiseDueDate: string; status: string; notes: string | null } | null;
  }>;
  recentFollowUps: Array<{ id: string; saleId: string | null; contactMethod: ContactMethod; outcome: FollowupOutcome; notes: string | null; nextFollowUpAt: string | null; createdAt: string; workerName: string }>;
  promises: Array<{ id: string; saleId: string | null; promisedAmountPesewas: number; promiseDueDate: string; status: 'OPEN' | 'KEPT' | 'BROKEN' | 'CANCELLED'; notes: string | null; createdAt: string; updatedAt: string }>;
}

export type CustomerDetailTab = 'open' | 'history' | 'buys' | 'collection';

export default function CustomerDetailScreen({
  customerId, onExit, onRecordPayment, initialTab = 'open', backLabel = 'Back to customers',
}: {
  customerId: string;
  /** Tab to open on; the Activity view opens on What they buy. */
  initialTab?: CustomerDetailTab;
  backLabel?: string;
  onExit: () => void;
  onRecordPayment: (c: { customerId: string; displayName: string }) => void;
}) {
  const [tab, setTab] = useState<CustomerDetailTab>(initialTab);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [openSales, setOpenSales] = useState<OpenSale[]>([]);
  const [debt, setDebt] = useState<DebtCollection | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showStatement, setShowStatement] = useState(false);
  const [showOverrides, setShowOverrides] = useState(false);
  const [showReturn, setShowReturn] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showRemind, setShowRemind] = useState(false);
  const [receiptDetail, setReceiptDetail] = useState<{ receipt: SaleReceipt; amountOutstandingPesewas: number | null; amountPaidPesewas: number } | null>(null);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);
  const workerRole = useSession((state) => state.workerRole);
  const canEditCreditPolicy = workerRole === 'SUPERVISOR' || workerRole === 'OWNER' || workerRole === 'FOUNDER';

  async function openReceipt(saleId: string) {
    setLoadingReceiptId(saleId);
    const r = await counter.getSaleReceipt(saleId);
    setLoadingReceiptId(null);
    if (!r.success) {
      setInfo(`Failed to load receipt: ${r.error}`);
      setTimeout(() => setInfo(null), 4000);
      return;
    }
    setReceiptDetail(r.data);
  }

  async function refresh() {
    const o = await counter.customerOverview(customerId);
    if (o.success) setOverview(o.data);
    const s = await counter.customerOpenSales(customerId);
    if (s.success) setOpenSales(s.data.sales);
    const d = await counter.debtCollectionGet(customerId);
    if (d.success) setDebt(d.data);
  }
  useEffect(() => { void refresh(); }, [customerId]);

  async function reconcile() {
    const r = await counter.reconcileCustomer(customerId);
    if (r.success) {
      setInfo(`Reconciled. Drift was ${r.data.driftPesewas} pesewas.`);
      setTimeout(() => setInfo(null), 4000);
      await refresh();
    }
  }

  async function setDebtStatus(saleId: string, status: DebtStatus) {
    setActionError(null);
    const r = await counter.debtStatusSet(saleId, status);
    if (!r.success) { setActionError(r.error); return; }
    setInfo(`Debt status set to ${status}.`);
    setTimeout(() => setInfo(null), 3500);
    await refresh();
  }

  async function updatePromise(promiseId: string, status: 'OPEN' | 'KEPT' | 'BROKEN' | 'CANCELLED') {
    setActionError(null);
    const r = await counter.paymentPromiseUpdate(promiseId, status);
    if (!r.success) { setActionError(r.error); return; }
    setInfo(`Promise marked ${status}.`);
    setTimeout(() => setInfo(null), 3500);
    await refresh();
  }

  if (!overview) return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex items-center justify-center">Loading…</div>
  );

  const utilPct = Math.min(150, Math.round(overview.utilizationBps / 100));
  const utilTone = utilPct >= 100 ? 'bg-danger' : utilPct >= 80 ? 'bg-warning' : 'bg-success';

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="Customer" onBack={onExit} backLabel={backLabel} />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-12 py-6 flex flex-col gap-5">
        <div className="flex items-baseline justify-between">
          <div>
            <div className="text-2xl font-semibold">{overview.displayName}</div>
            <div className="text-text-tertiary text-sm font-mono tnum">
              {overview.phone} · {overview.customerType}{overview.cashOnly ? ' · cash-only' : ''}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <Button onClick={() => setShowEdit(true)}>
              Edit customer
            </Button>
            <Button variant="primary" onClick={() => onRecordPayment({ customerId: overview.id, displayName: overview.displayName })}>
              Record payment
            </Button>
            <Button onClick={() => setShowStatement(true)}>
              Print statement
            </Button>
            <Button onClick={() => setShowOverrides(true)}>
              Price overrides
            </Button>
            <Button onClick={() => setShowReturn(true)}>
              Record return
            </Button>
            <Button onClick={onExit}>
              Back <span className="kbd">F9</span>
            </Button>
          </div>
        </div>

        {info && <FeedbackBanner tone="success">{info}</FeedbackBanner>}
        {actionError && <FeedbackBanner>{actionError}</FeedbackBanner>}
        {overview.driftPesewas !== 0 && (
          <FeedbackBanner tone="warning" className="flex items-center justify-between gap-3">
            <span>Cached balance ({formatMoney(overview.cachedBalancePesewas)}) differs from truth ({formatMoney(overview.trueBalancePesewas)}) by {formatMoney(overview.driftPesewas)} pesewas.</span>
            <Button variant="warning" size="sm" onClick={() => void reconcile()}>
              Reconcile
            </Button>
          </FeedbackBanner>
        )}
        {overview.blocked && (
          <FeedbackBanner>
            Blocked: {overview.blockedReason ?? '(no reason recorded)'}
          </FeedbackBanner>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="panel p-4">
            <div className="text-text-secondary uppercase tracking-wider text-xs">Owed to us</div>
            <div className="font-mono tnum text-3xl text-accent mt-1">{formatMoneyWithCurrency(overview.trueBalancePesewas)}</div>
            <div className="text-text-tertiary text-xs mt-1">
              {overview.ageOfOldestUnpaidDays === null ? 'no open sales' : `oldest ${overview.ageOfOldestUnpaidDays} days old`}
            </div>
          </div>
          <div className="panel p-4">
            <div className="text-text-secondary uppercase tracking-wider text-xs">Credit limit</div>
            <div className="font-mono tnum text-3xl mt-1">
              {overview.creditLimitPesewas > 0 ? formatMoneyWithCurrency(overview.creditLimitPesewas) : '—'}
            </div>
            {overview.creditLimitPesewas > 0 && (
              <div className="mt-2">
                <div className="bg-bg-deep h-2 w-full">
                  <div className={`${utilTone} h-2`} style={{ width: `${Math.min(100, utilPct)}%` }} />
                </div>
                <div className="text-text-tertiary text-xs mt-1">{utilPct}% utilized</div>
              </div>
            )}
          </div>
          <div className="panel p-4">
            <div className="text-text-secondary uppercase tracking-wider text-xs">Aging</div>
            <ul className="text-sm font-mono tnum mt-1 space-y-1">
              <li className="flex justify-between"><span className="text-text-secondary">0–30</span><span>{formatMoney(overview.agingBuckets.bucket0_30)}</span></li>
              <li className="flex justify-between"><span className="text-warning">31–60</span><span>{formatMoney(overview.agingBuckets.bucket31_60)}</span></li>
              <li className="flex justify-between"><span className="text-warning">61–90</span><span>{formatMoney(overview.agingBuckets.bucket61_90)}</span></li>
              <li className="flex justify-between"><span className="text-danger">90+</span><span>{formatMoney(overview.agingBuckets.bucket90_plus)}</span></li>
            </ul>
          </div>
        </div>

        <div className="flex overflow-x-auto overflow-y-hidden border-b border-border">
          <TabBtn active={tab === 'open'} onClick={() => setTab('open')}>Open sales ({openSales.length})</TabBtn>
          <TabBtn active={tab === 'history'} onClick={() => setTab('history')}>Recent activity</TabBtn>
          <TabBtn active={tab === 'buys'} onClick={() => setTab('buys')}>What they buy</TabBtn>
          <TabBtn active={tab === 'collection'} onClick={() => setTab('collection')}>Collection</TabBtn>
        </div>

        {tab === 'open' && (
          <div className="panel">
            <div className="px-4 py-2 text-text-tertiary text-xs border-b border-border">
              Click a row to see the items on that sale.
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Outstanding</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Age</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {openSales.map((s) => (
                  <TableRow
                    key={s.saleId}
                    onClick={() => void openReceipt(s.saleId)}
                    className="cursor-pointer"
                    title="View receipt"
                  >
                    <TableCell className="px-4 py-2 font-mono tnum">
                      {new Date(s.createdAt).toLocaleString()}
                      <span className="text-text-tertiary ml-2">#{s.saleId.slice(-6)}</span>
                      {loadingReceiptId === s.saleId && <span className="text-text-tertiary ml-2 text-xs">loading…</span>}
                    </TableCell>
                    <TableCell className="px-4 py-2 text-right font-mono tnum">{formatMoney(s.totalPesewas)}</TableCell>
                    <TableCell className="px-4 py-2 text-right font-mono tnum text-text-tertiary">{formatMoney(s.paidPesewas)}</TableCell>
                    <TableCell className="px-4 py-2 text-right font-mono tnum text-accent">{formatMoney(s.outstandingPesewas)}</TableCell>
                    <TableCell className={`px-4 py-2 font-mono tnum ${s.daysOverdue != null ? 'text-warning' : 'text-text-tertiary'}`}>
                      {s.dueDate ?? '—'}{s.daysOverdue != null ? ` · ${s.daysOverdue}d late` : ''}
                    </TableCell>
                    <TableCell className="px-4 py-2">{s.debtStatus}</TableCell>
                    <TableCell className={`px-4 py-2 text-right font-mono tnum ${s.ageDays > 90 ? 'text-danger' : s.ageDays > 30 ? 'text-warning' : ''}`}>{s.ageDays}d</TableCell>
                  </TableRow>
                ))}
                {openSales.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="px-4 py-4 text-text-tertiary text-center">No outstanding balance.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}

        {tab === 'history' && (
          <div className="grid grid-cols-2 gap-4">
            <div className="panel">
              <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Recent sales</div>
              <ul className="divide-y divide-border text-sm">
                {overview.recentSales.map((s) => (
                  <li
                    key={s.id}
                    onClick={() => !s.voided && void openReceipt(s.id)}
                    className={`px-4 py-2 flex justify-between ${s.voided ? 'line-through text-text-tertiary' : 'cursor-pointer hover:bg-bg-surface'}`}
                    title={s.voided ? 'Voided sale' : 'View receipt'}
                  >
                    <span className="font-mono tnum text-xs text-text-tertiary">
                      {new Date(s.createdAt).toLocaleDateString()}
                      <span className="ml-2">#{s.id.slice(-6)}</span>
                      {loadingReceiptId === s.id && <span className="ml-2">loading…</span>}
                    </span>
                    <span className="font-mono tnum">{formatMoney(s.totalPesewas)}{s.amountOutstandingPesewas > 0 ? ` (${formatMoney(s.amountOutstandingPesewas)} due)` : ''}</span>
                  </li>
                ))}
                {overview.recentSales.length === 0 && <li className="px-4 py-2 text-text-tertiary">none</li>}
              </ul>
            </div>
            <div className="panel">
              <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Recent payments</div>
              <ul className="divide-y divide-border text-sm">
                {overview.recentPayments.map((p) => (
                  <li key={p.id} className="px-4 py-2 flex justify-between">
                    <span className="font-mono tnum text-xs text-text-tertiary">
                      {new Date(p.receivedAt).toLocaleDateString()} · {p.paymentMethod}
                      {p.paymentReference ? ` · ${p.paymentReference}` : ''}
                    </span>
                    <span className="font-mono tnum text-success">{formatMoney(p.amountPesewas)}</span>
                  </li>
                ))}
                {overview.recentPayments.length === 0 && <li className="px-4 py-2 text-text-tertiary">none</li>}
              </ul>
            </div>
          </div>
        )}

        {tab === 'buys' && <CustomerBuysPanel customerId={customerId} />}

        {tab === 'collection' && debt && (
          <div className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-4">
            <div className="panel">
              <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                <div className="text-text-secondary uppercase tracking-wider text-xs">Recovery ledger</div>
                <div className="text-text-tertiary text-xs">
                  {debt.oldestOverdueDays == null ? 'nothing overdue' : `oldest overdue ${debt.oldestOverdueDays}d`}
                </div>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sale</TableHead>
                    <TableHead className="text-right">Due</TableHead>
                    <TableHead>Recovery</TableHead>
                    <TableHead>Next</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {debt.openSales.map((s) => (
                    <TableRow key={s.saleId}>
                      <TableCell className="px-4 py-3">
                        <Button variant="link" className="font-mono tnum text-accent hover:text-accent-light no-underline hover:underline" onClick={() => void openReceipt(s.saleId)}>
                          #{s.saleId.slice(-6)}
                        </Button>
                        <div className="text-text-tertiary text-xs">
                          {new Date(s.createdAt).toLocaleDateString()} · credit {formatMoney(s.creditPesewas)} · open {formatMoney(s.outstandingPesewas)}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-right font-mono tnum">
                        {s.dueDate ?? '—'}
                        <div className={s.daysOverdue != null ? 'text-warning text-xs' : 'text-text-tertiary text-xs'}>
                          {s.daysOverdue != null ? `${s.daysOverdue}d late` : 'current'}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <NativeSelect className="h-8 px-2"
                          value={s.debtStatus}
                          onChange={(e) => void setDebtStatus(s.saleId, e.target.value as DebtStatus)}>
                          {(['CURRENT', 'OVERDUE', 'PROMISED', 'RECOVERABLE', 'DOUBTFUL', 'DEAD'] as DebtStatus[]).map((st) => (
                            <option key={st} value={st}>{st}</option>
                          ))}
                        </NativeSelect>
                        {s.openPromise && (
                          <div className="text-text-tertiary text-xs mt-1">
                            promised {formatMoney(s.openPromise.promisedAmountPesewas)} by {s.openPromise.promiseDueDate}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-xs">
                        <div>{s.nextFollowUpAt ?? '—'}</div>
                        {s.lastFollowUpAt && <div className="text-text-tertiary">last {new Date(s.lastFollowUpAt).toLocaleDateString()}</div>}
                      </TableCell>
                    </TableRow>
                  ))}
                  {debt.openSales.length === 0 && (
                    <TableRow><TableCell colSpan={4} className="px-4 py-4 text-text-tertiary text-center">No debts to collect.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-col gap-4">
              {debt.totalOutstandingPesewas > 0 && (
                <Button variant="secondary" onClick={() => setShowRemind(true)}>
                  Send a reminder (WhatsApp or SMS)
                </Button>
              )}
              <DebtFollowUpForm
                sales={debt.openSales}
                onSubmit={async (payload) => {
                  setActionError(null);
                  const r = await counter.debtFollowupRecord({ customerId, ...payload });
                  if (!r.success) { setActionError(r.error); return; }
                  setInfo(payload.outcome === 'PROMISED_TO_PAY' ? 'Follow-up and promise recorded.' : 'Follow-up recorded.');
                  setTimeout(() => setInfo(null), 3500);
                  await refresh();
                }}
              />

              <div className="panel">
                <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Promises</div>
                <ul className="divide-y divide-border text-sm">
                  {debt.promises.map((p) => (
                    <li key={p.id} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="font-mono tnum">{formatMoney(p.promisedAmountPesewas)} by {p.promiseDueDate}</div>
                          <div className="text-text-tertiary text-xs">{p.status}{p.saleId ? ` · #${p.saleId.slice(-6)}` : ''}</div>
                        </div>
                        <NativeSelect className="text-xs h-8 px-2"
                          value={p.status}
                          onChange={(e) => void updatePromise(p.id, e.target.value as 'OPEN' | 'KEPT' | 'BROKEN' | 'CANCELLED')}>
                          {(['OPEN', 'KEPT', 'BROKEN', 'CANCELLED'] as const).map((st) => <option key={st} value={st}>{st}</option>)}
                        </NativeSelect>
                      </div>
                      {p.notes && <div className="text-text-tertiary text-xs mt-1">{p.notes}</div>}
                    </li>
                  ))}
                  {debt.promises.length === 0 && <li className="px-4 py-3 text-text-tertiary">No promises recorded.</li>}
                </ul>
              </div>

              <div className="panel">
                <div className="px-4 py-3 text-text-secondary uppercase tracking-wider text-xs border-b border-border">Recent follow-ups</div>
                <ul className="divide-y divide-border text-sm">
                  {debt.recentFollowUps.map((f) => (
                    <li key={f.id} className="px-4 py-3">
                      <div className="flex justify-between gap-3">
                        <span>{f.contactMethod} · {f.outcome}</span>
                        <span className="text-text-tertiary text-xs">{new Date(f.createdAt).toLocaleDateString()}</span>
                      </div>
                      <div className="text-text-tertiary text-xs">
                        {f.workerName}{f.saleId ? ` · #${f.saleId.slice(-6)}` : ''}{f.nextFollowUpAt ? ` · next ${f.nextFollowUpAt}` : ''}
                      </div>
                      {f.notes && <div className="text-text-secondary text-xs mt-1">{f.notes}</div>}
                    </li>
                  ))}
                  {debt.recentFollowUps.length === 0 && <li className="px-4 py-3 text-text-tertiary">No follow-ups yet.</li>}
                </ul>
              </div>
            </div>
          </div>
        )}
      </main>
      {showStatement && (
        <CustomerStatementModal
          customerId={overview.id}
          onClose={() => setShowStatement(false)}
        />
      )}
      {showOverrides && (
        <PriceOverridesModal
          customerId={overview.id}
          customerName={overview.displayName}
          onClose={() => setShowOverrides(false)}
        />
      )}
      {showReturn && (
        <CustomerReturnModal
          customerId={overview.id}
          customerName={overview.displayName}
          onClose={() => setShowReturn(false)}
          onRecorded={(s) => {
            setShowReturn(false);
            setInfo(`Return recorded — refund ${formatMoney(s.totalRefundPesewas)}.`);
            setTimeout(() => setInfo(null), 4000);
            void refresh();
          }}
        />
      )}
      {showEdit && (
        <CustomerEditModal
          customer={overview}
          canEditCreditPolicy={canEditCreditPolicy}
          onCancel={() => setShowEdit(false)}
          onSaved={() => {
            setShowEdit(false);
            setInfo('Customer information updated.');
            setTimeout(() => setInfo(null), 3500);
            void refresh();
          }}
        />
      )}
      {showRemind && (
        <DebtReminderDialog customerId={customerId} onClose={() => setShowRemind(false)}
          onSent={(m) => {
            setShowRemind(false);
            setInfo(m);
            setTimeout(() => setInfo(null), 5000);
            void refresh();
          }} />
      )}
      {receiptDetail && (
        <ReceiptPrintModal
          receipt={receiptDetail.receipt}
          amountPaidPesewas={receiptDetail.amountPaidPesewas}
          amountOutstandingPesewas={receiptDetail.amountOutstandingPesewas}
          onClose={() => setReceiptDetail(null)}
        />
      )}
    </div>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <NavTab active={active} onClick={onClick}>{children}</NavTab>;
}
