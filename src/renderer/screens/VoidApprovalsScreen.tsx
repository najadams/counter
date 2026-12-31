import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { counter } from '../lib/ipc';
import { formatMoneyWithCurrency } from '../../shared/lib/money';
import type { SaleVoidRequestDetail, SaleVoidRequestSummary } from '../../shared/types/ipc';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { reviewStatusTone } from '../lib/tones';
import { Segmented } from '../components/ui/segmented';
import { Textarea } from '../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { formatDateTime } from '../lib/dates';
import { channelLabel } from '../lib/labels';

type Tab = 'PENDING' | 'HISTORY';

export default function VoidApprovalsScreen({ onExit, backLabel }: { onExit: () => void; backLabel?: string }) {
  const [tab, setTab] = useState<Tab>('PENDING');
  const [rows, setRows] = useState<SaleVoidRequestSummary[]>([]);
  const [selected, setSelected] = useState<SaleVoidRequestDetail | null>(null);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const result = await counter.saleVoidRequestList({
      scope: 'REVIEWABLE', status: tab === 'PENDING' ? 'PENDING' : 'RESOLVED', limit: 100,
    });
    setLoading(false);
    if (!result.success) { setError(result.error); return; }
    setRows(result.data.requests);
    setError(null);
    if (selected) {
      const current = result.data.requests.find((row) => row.id === selected.id);
      if (!current || current.status !== selected.status) setSelected(null);
    }
  }, [tab, selected]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 10_000);
    const onFocus = () => void refresh();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F9' || event.key === 'Escape') {
        event.preventDefault();
        if (selected) setSelected(null); else onExit();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
    };
  }, [refresh, selected, onExit]);

  async function open(row: SaleVoidRequestSummary) {
    setError(null); setMessage(null); setNote('');
    const result = await counter.saleVoidRequestGet(row.id);
    if (!result.success) { setError(result.error); return; }
    setSelected(result.data);
  }

  async function decide(decision: 'APPROVE' | 'DECLINE') {
    if (!selected || deciding) return;
    if (decision === 'DECLINE' && note.trim().length < 3) {
      setError('Enter a short reason for declining this request.');
      return;
    }
    setDeciding(true); setError(null);
    const result = await counter.saleVoidRequestReview({
      requestId: selected.id, decision, note: note.trim() || null,
    });
    setDeciding(false);
    if (!result.success) { setError(result.error); return; }
    const affected = result.data.payments.map((payment) => payment.method.replace(/_/g, ' ')).join(', ');
    const cash = result.data.cashRefundPesewas
      ? ` ${result.data.refundDrawerName ?? 'The cashier'} gives ${formatMoneyWithCurrency(result.data.cashRefundPesewas)} cash back from their drawer; it is recorded there.`
      : '';
    setMessage(decision === 'APPROVE'
      ? `Receipt #${result.data.saleId.slice(-8)} is voided. Complete the physical refund/restocking for: ${affected || 'the original tender'}.${cash}`
      : `Request for receipt #${result.data.saleId.slice(-8)} was declined; the sale remains valid.`);
    setSelected(null); setNote('');
    await refresh();
  }

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle={FRIENDLY_UI_ENABLED ? "Review sale cancellations" : "void approvals"} onBack={onExit} backLabel={backLabel} />
      <main className="flex-1 max-w-7xl w-full mx-auto px-gutter py-6 flex flex-col gap-5">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="eyebrow">Senior review queue</div>
            <h1 className="text-2xl font-semibold mt-1">Void approvals</h1>
            <p className="text-sm text-text-secondary mt-1">Review the receipt and its full stock, credit, tax, and cash effect before deciding.</p>
          </div>
          <Segmented label="Show" value={tab} onChange={(next) => { setTab(next); setSelected(null); }}
            options={[{ value: 'PENDING', label: 'Pending' }, { value: 'HISTORY', label: 'History' }]} />
        </header>

        {error && <FeedbackBanner>{error}</FeedbackBanner>}
        {message && <div className="panel border-success/50 p-4 text-sm text-success">{message}</div>}

        <section className="panel overflow-hidden">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Requested</TableHead><TableHead>Receipt</TableHead><TableHead>Requested by</TableHead><TableHead>Reason</TableHead><TableHead>Amount</TableHead><TableHead>Status</TableHead><TableHead></TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-mono">{formatDateTime(row.requestedAt)}</TableCell>
                    <TableCell><div className="font-mono">#{row.saleId.slice(-8)}</div><div className="text-xs text-text-tertiary">{row.saleWorkerName}</div></TableCell>
                    <TableCell>{row.requesterName}</TableCell>
                    <TableCell className="max-w-xs">{row.reason}</TableCell>
                    <TableCell className="text-right font-mono tnum">{formatMoneyWithCurrency(row.totalPesewas)}</TableCell>
                    <TableCell><Status status={row.status} /></TableCell>
                    <TableCell className="text-right"><Button variant="secondary" size="sm" onClick={() => void open(row)}>{row.status === 'PENDING' ? 'Review' : 'View'}</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {!loading && rows.length === 0 && <div className="empty-state">{tab === 'PENDING' ? 'No void requests are waiting.' : 'No reviewed requests yet.'}</div>}
          {loading && <div className="empty-state">Loading requests…</div>}
        </section>

        {selected && <ReviewPanel request={selected} note={note} setNote={setNote} deciding={deciding} onClose={() => setSelected(null)} onDecide={decide} />}
      </main>
    </div>
  );
}

function ReviewPanel({ request, note, setNote, deciding, onClose, onDecide }: {
  request: SaleVoidRequestDetail;
  note: string;
  setNote: (value: string) => void;
  deciding: boolean;
  onClose: () => void;
  onDecide: (decision: 'APPROVE' | 'DECLINE') => Promise<void>;
}) {
  const inventoryValue = request.lines.reduce((sum, line) => sum + line.inventoryValuePesewas, 0);
  return (
    <section className="panel p-5 sm:p-6 flex flex-col gap-5 border-warning/60">
      <div className="flex justify-between gap-3">
        <div><div className="eyebrow">Receipt #{request.saleId.slice(-8)}</div><h2 className="text-xl font-semibold mt-1">{formatMoneyWithCurrency(request.totalPesewas)} · {channelLabel(request.channel)}</h2></div>
        <Status status={request.status} />
      </div>
      <div className="grid sm:grid-cols-3 gap-3">
        <Info label="Cashier" value={request.saleWorkerName} />
        <Info label="Customer" value={request.customerName ?? 'Walk-in'} />
        <Info label="Requested by" value={`${request.requesterName} · ${formatDateTime(request.requestedAt)}`} />
      </div>
      <div className="notice notice-warning"><strong>Requested reason:</strong> {request.reason}</div>
      <div className="grid lg:grid-cols-2 gap-4">
        <div className="subpanel">
          <h3>Receipt lines and stock effect</h3>
          {request.lines.map((line) => <div key={`${line.productId}-${line.unitName ?? ''}`} className="flex justify-between gap-3 py-2 border-t border-border-subtle text-sm"><span>{line.quantity} × {line.productName}{line.unitName ? ` (${line.unitName})` : ''}</span><span className="font-mono">{formatMoneyWithCurrency(line.lineTotalPesewas)}</span></div>)}
          <p className="text-xs text-text-secondary mt-2">Approval restores {request.lines.reduce((sum, line) => sum + line.canonicalQuantity, 0)} canonical unit(s) at the original recorded cost of {formatMoneyWithCurrency(inventoryValue)}.</p>
        </div>
        <div className="subpanel">
          <h3>Money and accounting effect</h3>
          {request.payments.map((payment) => <div key={payment.method} className="flex justify-between py-2 border-t border-border-subtle text-sm"><span>{payment.method.replace(/_/g, ' ')}</span><span className="font-mono">{formatMoneyWithCurrency(payment.amountPesewas)}</span></div>)}
          <div className="mt-2 pt-2 border-t border-border-subtle text-xs text-text-secondary space-y-1">
            <div className="flex justify-between"><span>Net sales reversed</span><span className="font-mono">{formatMoneyWithCurrency(request.accountingEffect.netSalesPesewas)}</span></div>
            <div className="flex justify-between"><span>COGS reversed</span><span className="font-mono">{formatMoneyWithCurrency(request.accountingEffect.cogsPesewas)}</span></div>
            {(request.accountingEffect.vatPesewas + request.accountingEffect.nhilPesewas + request.accountingEffect.getfundPesewas) > 0 && <>
              <div className="flex justify-between"><span>VAT reversed</span><span className="font-mono">{formatMoneyWithCurrency(request.accountingEffect.vatPesewas)}</span></div>
              <div className="flex justify-between"><span>NHIL reversed</span><span className="font-mono">{formatMoneyWithCurrency(request.accountingEffect.nhilPesewas)}</span></div>
              <div className="flex justify-between"><span>GETFund reversed</span><span className="font-mono">{formatMoneyWithCurrency(request.accountingEffect.getfundPesewas)}</span></div>
            </>}
          </div>
          <p className="text-xs text-text-secondary mt-2">Approval reverses inventory, payment rails, and {request.creditBalanceDeltaPesewas ? `customer credit by ${formatMoneyWithCurrency(Math.abs(request.creditBalanceDeltaPesewas))}` : 'no customer credit'} in the same transaction.</p>
          {request.payments.some((payment) => payment.method === 'CASH') && (
            <p className="text-xs mt-2">
              {request.cashRefundPesewas
                ? <>Cash back: <span className="font-mono">{formatMoneyWithCurrency(request.cashRefundPesewas)}</span> from {request.refundDrawerName ?? 'the requester'}’s drawer, recorded as a refund in that shift.</>
                : 'No cash goes back: the requester says no money changed hands.'}
            </p>
          )}
        </div>
      </div>
      {request.status === 'PENDING' ? <>
        <label className="text-sm text-text-secondary">Review note <span className="text-text-tertiary">(required when declining)</span>
          <Textarea className="mt-1" value={note} onChange={(event) => setNote(event.target.value)} maxLength={200} rows={3} placeholder="Why are you approving or declining?" />
        </label>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={deciding || note.trim().length < 3} onClick={() => void onDecide('DECLINE')}>Decline request</Button>
          <Button variant="primary" disabled={deciding} onClick={() => void onDecide('APPROVE')}>{deciding ? 'Posting reversal…' : 'Approve and void sale'}</Button>
        </div>
      </> : <div className="notice"><strong>{request.status === 'APPROVED' ? 'Approved' : request.status === 'DECLINED' ? 'Declined' : 'Withdrawn'}</strong>{request.reviewerName ? ` by ${request.reviewerName}` : ''}{request.reviewedAt ? ` on ${formatDateTime(request.reviewedAt)}` : ''}. {request.reviewNote ?? ''}</div>}
    </section>
  );
}

function Status({ status }: { status: SaleVoidRequestSummary['status'] }) {
  return <Badge tone={reviewStatusTone(status)}>{status.toLowerCase()}</Badge>;
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="subpanel"><div className="eyebrow">{label}</div><div className="text-sm mt-1">{value}</div></div>;
}
