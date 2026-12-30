// CustomersScreen: aging-focused list of who owes us what.

import { XIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { counter } from '../lib/ipc';
import { AppHeader } from '../components/AppHeader';
import { formatMoney, formatMoneyWithCurrency } from '../../shared/lib/money';
import CustomerDetailScreen from './CustomerDetailScreen';
import { RecordPaymentModal } from '../components/RecordPaymentModal';
import { CustomerCreateModal } from '../components/CustomerCreateModal';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Segmented } from '../components/ui/segmented';
import { CustomerActivityView } from '../components/CustomerActivityView';
import { DebtChaseView } from '../components/DebtChaseView';
import type { DebtChaseList } from '../../shared/types/ipc';
import type { CustomerDetailTab } from './CustomerDetailScreen';

interface Row {
  id: string; displayName: string; businessName: string | null; phone: string; customerType: string;
  creditLimitPesewas: number; trueBalancePesewas: number; blocked: boolean;
  ageOfOldestUnpaidDays: number | null;
  oldestUnpaidBucket: 'bucket0_30' | 'bucket31_60' | 'bucket61_90' | 'bucket90_plus' | null;
  needsReconcile: boolean;
}
interface Aging { bucket0_30: number; bucket31_60: number; bucket61_90: number; bucket90_plus: number; total: number; blockedCount: number; needsReviewCount: number }

const BUCKET_LABEL: Record<string, string> = {
  bucket0_30: '0–30 days', bucket31_60: '31–60', bucket61_90: '61–90', bucket90_plus: '90+',
};

export default function CustomersScreen({ onExit, startWith, backLabel }: {
  onExit: () => void;
  /** Open one customer's What they buy; closing it leaves this screen. */
  startWith?: string;
  /** Where that customer's Back goes. */
  backLabel?: string;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [aging, setAging] = useState<Aging | null>(null);
  const [filter, setFilter] = useState('');
  const [bucket, setBucket] = useState<Row['oldestUnpaidBucket'] | null>(null);
  const [includeBlocked, setIncludeBlocked] = useState(false);
  const [includeZero, setIncludeZero] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<string | null>(startWith ?? null);
  const [detailTab, setDetailTab] = useState<CustomerDetailTab>(startWith ? 'buys' : 'open');
  const [view, setView] = useState<'owes' | 'chase' | 'activity'>('owes');
  const [chase, setChase] = useState<DebtChaseList['counts'] | null>(null);
  const [paidCount, setPaidCount] = useState(0);
  const [showPay, setShowPay] = useState<{ customerId: string; displayName: string } | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  async function refresh() {
    const r = await counter.listCustomersByOutstanding({
      ...(bucket ? { agingBucket: bucket } : {}),
      includeBlocked, includeZeroBalance: includeZero,
    });
    if (r.success) setRows(r.data.customers);
    const s = await counter.customerAgingSummary();
    if (s.success) setAging(s.data);
    const c = await counter.debtChaseList();
    if (c.success) setChase(c.data.counts);
  }

  function closeCustomer() {
    if (startWith) { onExit(); return; }
    setSelectedCustomer(null);
  }

  useEffect(() => {
    void refresh();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F9' || e.key === 'Escape') {
        e.preventDefault();
        if (showPay) setShowPay(null);
        else if (selectedCustomer) closeCustomer();
        else onExit();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomer, showPay, onExit, bucket, includeBlocked, includeZero]);

  const paymentModal = showPay && (
    <RecordPaymentModal
      customerId={showPay.customerId}
      customerName={showPay.displayName}
      onCancel={() => setShowPay(null)}
      onDone={() => { setShowPay(null); setPaidCount((n) => n + 1); void refresh(); }}
    />
  );

  if (selectedCustomer) {
    return (
      <>
        <CustomerDetailScreen
          // A payment changes everything on the page: load it again.
          key={paidCount}
          customerId={selectedCustomer}
          initialTab={detailTab}
          backLabel={backLabel}
          onExit={() => { closeCustomer(); void refresh(); }}
          onRecordPayment={(c) => setShowPay(c)}
        />
        {paymentModal}
      </>
    );
  }

  function openCustomer(id: string, tab: CustomerDetailTab) {
    setDetailTab(tab);
    setSelectedCustomer(id);
  }

  const visible = rows.filter((r) =>
    !filter || r.displayName.toLowerCase().includes(filter.toLowerCase())
    || (r.businessName?.toLowerCase().includes(filter.toLowerCase()) ?? false)
    || r.phone.includes(filter),
  );

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="Customers" onBack={onExit} />
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-12 py-6 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-3">
          <Segmented label="Customers view" value={view} onChange={setView}
            options={[{ value: 'owes', label: 'Who owes' }, { value: 'chase', label: 'To chase' }, { value: 'activity', label: 'Activity' }]} />
          <div className="flex items-center gap-3">
            <Button variant="primary"
              onClick={() => setShowAdd(true)}>
              + Add customer
            </Button>
            <span className="text-text-tertiary text-xs"><span className="kbd">F9</span> back</span>
          </div>
        </div>

        {view === 'activity' && <CustomerActivityView onOpenCustomer={(id) => openCustomer(id, 'buys')} />}

        {view === 'chase' && (
          <DebtChaseView refreshKey={paidCount}
            onOpenCustomer={(id) => openCustomer(id, 'collection')}
            onTakePayment={(c) => setShowPay(c)} />
        )}

        {view === 'owes' && chase && chase.chaseToday > 0 && (
          <button type="button" onClick={() => setView('chase')}
            className="panel border-warning/60 px-4 py-3 text-left text-sm hover:bg-warning/5 flex flex-wrap items-center gap-x-2">
            <span className="font-medium">
              {chase.chaseToday === 1 ? '1 customer' : `${chase.chaseToday} customers`} to chase today
            </span>
            <span className="text-text-secondary">· <span className="font-mono tnum">{formatMoneyWithCurrency(chase.chaseTodayPesewas)}</span></span>
            {chase.promisesDueToday > 0 && (
              <span className="text-text-secondary">· {chase.promisesDueToday === 1 ? '1 promise' : `${chase.promisesDueToday} promises`} due today</span>
            )}
            <span className="ml-auto text-accent">Open To chase →</span>
          </button>
        )}

        {view === 'owes' && aging && (
          <div className="grid grid-cols-5 gap-3">
            <KPI label="0–30 days" value={formatMoney(aging.bucket0_30)} tone="ok"
              onClick={() => setBucket(bucket === 'bucket0_30' ? null : 'bucket0_30')}
              active={bucket === 'bucket0_30'} />
            <KPI label="31–60" value={formatMoney(aging.bucket31_60)} tone="warn"
              onClick={() => setBucket(bucket === 'bucket31_60' ? null : 'bucket31_60')}
              active={bucket === 'bucket31_60'} />
            <KPI label="61–90" value={formatMoney(aging.bucket61_90)} tone="warn"
              onClick={() => setBucket(bucket === 'bucket61_90' ? null : 'bucket61_90')}
              active={bucket === 'bucket61_90'} />
            <KPI label="90+ days" value={formatMoney(aging.bucket90_plus)} tone="bad"
              onClick={() => setBucket(bucket === 'bucket90_plus' ? null : 'bucket90_plus')}
              active={bucket === 'bucket90_plus'} />
            <KPI label="TOTAL OWED" value={formatMoneyWithCurrency(aging.total)} large />
          </div>
        )}

        {view === 'owes' && (<>
        <div className="flex items-center gap-3">
          <Input className="flex-1" value={filter} onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by customer, company, or phone…" />
          <label className="flex items-center gap-2 text-text-secondary text-sm">
            <input type="checkbox" checked={includeBlocked} onChange={(e) => setIncludeBlocked(e.target.checked)} />
            include blocked
          </label>
          <label className="flex items-center gap-2 text-text-secondary text-sm">
            <input type="checkbox" checked={includeZero} onChange={(e) => setIncludeZero(e.target.checked)} />
            include 0-balance
          </label>
          {bucket && (
            <Button variant="ghost" onClick={() => setBucket(null)}>
              clear bucket: {BUCKET_LABEL[bucket]} <XIcon aria-hidden="true" />
            </Button>
          )}
        </div>

        <div className="panel overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead className="text-right">Limit</TableHead>
                <TableHead>Oldest unpaid</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((r) => {
                const overLimit = r.creditLimitPesewas > 0 && r.trueBalancePesewas >= r.creditLimitPesewas;
                const tone = r.oldestUnpaidBucket === 'bucket90_plus' ? 'text-danger'
                  : r.oldestUnpaidBucket === 'bucket61_90' ? 'text-warning'
                  : r.oldestUnpaidBucket === 'bucket31_60' ? 'text-warning'
                  : 'text-text-primary';
                return (
                  <TableRow key={r.id} className="cursor-pointer"
                      onClick={() => openCustomer(r.id, 'open')}
                      title="Open customer details (open sales, recent sales, receipts)">
                    <TableCell className="px-4 py-3">
                      <button onClick={(e) => { e.stopPropagation(); openCustomer(r.id, 'open'); }}
                        className="text-left text-accent hover:underline font-medium">
                        {r.displayName}
                        {r.needsReconcile && <span className="ml-2 text-warning text-xs">drift</span>}
                      </button>
                      <div className="text-text-tertiary text-xs">{r.businessName ? `${r.businessName} · ` : ''}{r.customerType} · click row for details</div>
                    </TableCell>
                    <TableCell className="px-4 py-3 font-mono tnum">{r.phone}</TableCell>
                    <TableCell className={`px-4 py-3 text-right font-mono tnum ${tone}`}>{formatMoney(r.trueBalancePesewas)}</TableCell>
                    <TableCell className={`px-4 py-3 text-right font-mono tnum ${overLimit ? 'text-warning' : 'text-text-tertiary'}`}>
                      {r.creditLimitPesewas > 0 ? formatMoney(r.creditLimitPesewas) : '—'}
                    </TableCell>
                    <TableCell className={`px-4 py-3 ${tone}`}>
                      {r.ageOfOldestUnpaidDays === null ? '—' : `${r.ageOfOldestUnpaidDays} days · ${BUCKET_LABEL[r.oldestUnpaidBucket!]}`}
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      {r.blocked ? <span className="text-danger">blocked</span>
                        : overLimit ? <span className="text-warning">over limit</span>
                        : <span className="text-success">ok</span>}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">
                      <Button variant="primary" size="sm"
                        onClick={(e) => { e.stopPropagation(); setShowPay({ customerId: r.id, displayName: r.displayName }); }}>
                        Take payment
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {visible.length === 0 && (
                <TableRow><TableCell colSpan={7} className="px-4 py-6 text-text-tertiary text-center">No customers match.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        </>)}
      </main>

      {paymentModal}

      {showAdd && (
        <CustomerCreateModal
          onCancel={() => setShowAdd(false)}
          onCreated={() => { setShowAdd(false); void refresh(); }}
        />
      )}
    </div>
  );
}

function KPI({ label, value, tone = 'ok', large, onClick, active }: {
  label: string; value: string; tone?: 'ok' | 'warn' | 'bad'; large?: boolean;
  onClick?: () => void; active?: boolean;
}) {
  const c = tone === 'bad' ? 'text-danger' : tone === 'warn' ? 'text-warning' : 'text-text-primary';
  const border = active ? 'border-accent' : 'border-border';
  const inner = (
    <>
      <div className="text-text-secondary uppercase tracking-wider text-xs">{label}</div>
      <div className={`font-mono tnum mt-1 ${large ? 'text-2xl text-accent' : 'text-xl ' + c}`}>{value}</div>
    </>
  );
  return onClick ? (
    <button onClick={onClick} className={`panel ${border} p-4 text-left hover:border-accent hover:bg-accent/5`}>
      {inner}
    </button>
  ) : (
    <div className={`panel ${border} p-4`}>{inner}</div>
  );
}
