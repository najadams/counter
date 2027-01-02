// SupervisorActionsScreen — the owner's to-check list.
//
// Supervisors void sales, edit sales, change prices and receive deliveries without anyone
// approving them first. Each one lands here until an owner or founder marks
// it checked, so it is approved after the fact rather than before. Checking
// changes nothing in the books; to undo something, use the usual tools
// (a return, a new sale, a supplier correction).

import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { counter } from '../lib/ipc';
import { formatMoneyWithCurrency } from '../../shared/lib/money';
import type { DirectActionKind, DirectActionRow } from '../../shared/types/ipc';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Segmented } from '../components/ui/segmented';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { formatDateTime } from '../lib/dates';

const KIND_LABEL: Record<DirectActionKind, string> = {
  SALE_VOID: 'Voided a sale',
  SALE_EDIT: 'Edited a sale',
  SALE_PRICE: 'Changed a price',
  STOCK_RECEIPT: 'Received stock',
  SHIFT_AUTO_CLOSED: 'Shift closed by itself',
  CASH_MOVED: 'Moved cash',
  DEPOSIT_SETTLED: 'Confirmed a deposit',
};

function amountLabel(row: DirectActionRow): string {
  // Signed: an edit's change in total, or what changed prices made against
  // the catalog.
  if (row.kind === 'SALE_EDIT' || row.kind === 'SALE_PRICE') {
    if (row.amountPesewas === 0) return 'Total unchanged';
    return `${row.amountPesewas > 0 ? '+' : '−'}${formatMoneyWithCurrency(Math.abs(row.amountPesewas))}`;
  }
  if (row.kind === 'SHIFT_AUTO_CLOSED') return `${formatMoneyWithCurrency(row.amountPesewas)} expected`;
  return formatMoneyWithCurrency(row.amountPesewas);
}

export default function SupervisorActionsScreen({ onExit, backLabel }: { onExit: () => void; backLabel?: string }) {
  const [tab, setTab] = useState<'UNCHECKED' | 'ALL'>('UNCHECKED');
  const [rows, setRows] = useState<DirectActionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const result = await counter.directActionList({ status: tab, limit: 150 });
    setLoading(false);
    if (!result.success) { setError(result.error); return; }
    setRows(result.data.actions); setError(null);
  }, [tab]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 10_000);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F9' || event.key === 'Escape') { event.preventDefault(); onExit(); }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.clearInterval(interval); window.removeEventListener('keydown', onKey); };
  }, [refresh, onExit]);

  async function check(id: string) {
    setBusyId(id); setError(null);
    const result = await counter.directActionCheck(id);
    setBusyId(null);
    if (!result.success) { setError(result.error); return; }
    await refresh();
  }

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="Staff actions" onBack={onExit} backLabel={backLabel} />
      <main className="flex-1 max-w-7xl w-full mx-auto px-gutter py-6 flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-sm text-text-secondary max-w-3xl">
              Supervisors void, edit, change prices and receive without waiting for approval. Look over each one and mark it checked.
              For a shift that closed by itself, count the drawer against the amount expected.
              Checking doesn't change anything in the books.
            </p>
          </div>
          <Segmented
            label="Show"
            value={tab}
            onChange={(value) => { setTab(value); setLoading(true); }}
            options={[{ value: 'UNCHECKED', label: 'To check' }, { value: 'ALL', label: 'All' }]}
          />
        </div>
        {error && <FeedbackBanner>{error}</FeedbackBanner>}
        <div className="panel overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="text-sm">
              {rows.map((row) => (
                <TableRow key={row.id} className="border-t border-border align-top">
                  <TableCell className="px-4 py-3 font-mono tnum whitespace-nowrap">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell className="px-4 py-3">{row.workerName}</TableCell>
                  <TableCell className="px-4 py-3">
                    <div className="font-medium">{KIND_LABEL[row.kind]}</div>
                    <div className="text-text-secondary">{row.summary}</div>
                    {row.reason && <div className="text-text-tertiary text-xs mt-1">Reason: {row.reason}</div>}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-right font-mono tnum whitespace-nowrap">{amountLabel(row)}</TableCell>
                  <TableCell className="px-4 py-3 text-right whitespace-nowrap">
                    {row.checkedAt
                      ? <Badge tone="success">Checked{row.checkedByName ? ` by ${row.checkedByName}` : ''}</Badge>
                      : <Button size="sm" variant="primary" disabled={busyId === row.id} onClick={() => void check(row.id)}>
                          {busyId === row.id ? 'Saving…' : 'Mark checked'}
                        </Button>}
                  </TableCell>
                </TableRow>
              ))}
              {!loading && rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="px-4 py-6 text-text-tertiary text-center">
                    {tab === 'UNCHECKED' ? 'Nothing to check.' : 'No staff actions yet.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </main>
    </div>
  );
}
