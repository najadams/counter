// Record a debt follow-up (call, WhatsApp, visit…), optionally with a payment
// promise. Used on the customer's Collection tab and from "To chase" on the
// Customers page.

import { useState } from 'react';
import { formatMoney, parseCedisToPesewas } from '../../shared/lib/money';
import type { DebtContactMethod, DebtFollowupOutcome } from '../../shared/types/ipc';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { Textarea } from './ui/textarea';
import { codeLabel } from '../lib/labels';

type ContactMethod = DebtContactMethod;
type FollowupOutcome = DebtFollowupOutcome;

export interface FollowUpPayload {
  saleId: string | null;
  contactMethod: ContactMethod;
  outcome: FollowupOutcome;
  notes: string | null;
  nextFollowUpAt: string | null;
  promisedAmountPesewas?: number | null;
  promiseDueDate?: string | null;
}

export function DebtFollowUpForm({
  sales,
  onSubmit,
  defaultMethod = 'CALL',
  defaultOutcome = 'REMINDER_SENT',
}: {
  sales: Array<{ saleId: string; outstandingPesewas: number }>;
  onSubmit: (payload: FollowUpPayload) => Promise<void>;
  defaultMethod?: ContactMethod;
  defaultOutcome?: FollowupOutcome;
}) {
  const [saleId, setSaleId] = useState<string>('');
  const [contactMethod, setContactMethod] = useState<ContactMethod>(defaultMethod);
  const [outcome, setOutcome] = useState<FollowupOutcome>(defaultOutcome);
  const [notes, setNotes] = useState('');
  const [nextFollowUpAt, setNextFollowUpAt] = useState('');
  const [promisedAmount, setPromisedAmount] = useState('');
  const [promiseDueDate, setPromiseDueDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function submit() {
    setLocalError(null);
    const payload: Parameters<typeof onSubmit>[0] = {
      saleId: saleId || null,
      contactMethod,
      outcome,
      notes: notes.trim() || null,
      nextFollowUpAt: nextFollowUpAt || null,
    };
    if (outcome === 'PROMISED_TO_PAY') {
      const amount = parseCedisToPesewas(promisedAmount);
      if (amount == null || amount <= 0) { setLocalError('Promise amount must be positive.'); return; }
      if (!promiseDueDate) { setLocalError('Promise due date is required.'); return; }
      payload.promisedAmountPesewas = amount;
      payload.promiseDueDate = promiseDueDate;
    }
    setSubmitting(true);
    await onSubmit(payload);
    setSubmitting(false);
    setNotes('');
    setNextFollowUpAt('');
    setPromisedAmount('');
    setPromiseDueDate('');
  }

  return (
    <div className="panel p-4 flex flex-col gap-3">
      <div className="text-base font-semibold text-text-primary">Record follow-up</div>
      <NativeSelect value={saleId} onChange={(e) => setSaleId(e.target.value)}>
        <option value="">Customer-level note</option>
        {sales.map((s) => (
          <option key={s.saleId} value={s.saleId}>
            #{s.saleId.slice(-6)} · {formatMoney(s.outstandingPesewas)} open
          </option>
        ))}
      </NativeSelect>
      <div className="grid grid-cols-2 gap-2">
        <NativeSelect value={contactMethod} onChange={(e) => setContactMethod(e.target.value as ContactMethod)}>
          {(['CALL', 'WHATSAPP', 'VISIT', 'IN_PERSON', 'SMS', 'OTHER'] as ContactMethod[]).map((m) => (
            <option key={m} value={m}>{codeLabel(m)}</option>
          ))}
        </NativeSelect>
        <NativeSelect value={outcome} onChange={(e) => setOutcome(e.target.value as FollowupOutcome)}>
          {(['REMINDER_SENT', 'PROMISED_TO_PAY', 'PART_PAID', 'NO_ANSWER', 'DISPUTED', 'REFUSED', 'OTHER'] as FollowupOutcome[]).map((o) => (
            <option key={o} value={o}>{codeLabel(o)}</option>
          ))}
        </NativeSelect>
      </div>
      <Textarea className="min-h-20"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Notes" />
      <label className="text-text-secondary text-sm">Next follow-up</label>
      <Input type="date" value={nextFollowUpAt} onChange={(e) => setNextFollowUpAt(e.target.value)} />
      {outcome === 'PROMISED_TO_PAY' && (
        <div className="grid grid-cols-2 gap-2">
          <Input className="font-mono tnum"
            value={promisedAmount}
            onChange={(e) => setPromisedAmount(e.target.value)}
            placeholder="Promise amount" />
          <Input type="date" value={promiseDueDate} onChange={(e) => setPromiseDueDate(e.target.value)} />
        </div>
      )}
      {localError && <div className="text-danger text-sm">{localError}</div>}
      <Button variant="primary"
        onClick={() => void submit()}
        disabled={submitting}>
        {submitting ? 'Recording…' : 'Record follow-up'}
      </Button>
    </div>
  );
}
