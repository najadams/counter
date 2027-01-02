// StartTheBooksView — the guided way for a shop that already trades to start
// its books (the ledger cutover), on a page of its own under Reports → Money.
//
// Three steps: put right whatever stands in the way, count the money, check
// the sum and start. Counter fills in what its own records already know (stock
// at cost, what customers owe, what the shop owes); those are locked, because
// books that open with other figures could never agree with the records. The
// owner only counts the money in each place.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { counter } from '../../lib/ipc';
import { formatDate } from '../../lib/dates';
import { formatMoney, formatMoneyWithCurrency, parseCedisToPesewas } from '../../../shared/lib/money';
import type {
  ManagementAccountsListResponse,
  ManagementCutoverPreviewResponse,
} from '../../../shared/types/ipc';
import { useBankInUse } from '../../store/paymentSettings';
import { useBooksDraft, type BooksStep } from '../../store/booksDraft';
import { useSession } from '../../store/session';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { ReportSkeleton } from '../../components/ReportSkeleton';

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const day = (iso: string) => formatDate(`${iso}T12:00:00`);
/** Main writes dates as 2026-12-31; people read 31 Dec 2026. */
const readable = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, day);

const isBad = (raw: string | undefined) => !!raw?.trim() && parseCedisToPesewas(raw) == null;
const toPesewas = (raw: string | undefined) => parseCedisToPesewas(raw ?? '') ?? 0;

interface SumLine { id: string; label: string; amountPesewas: number }

const STEPS: Record<BooksStep, string> = { 1: 'Get ready', 2: 'Count the money', 3: 'Check and start' };

export function StartTheBooksView({ reportAccessToken, onExit, onOpenStocktake }: {
  reportAccessToken: string;
  /** Back to the Money summary. */
  onExit: () => void;
  onOpenStocktake?: () => void;
}) {
  const workerId = useSession((state) => state.workerId);
  const bankInUse = useBankInUse();
  const { step, money, records, other, openFor, setStep, setAmount, clear } = useBooksDraft();
  const [data, setData] = useState<ManagementAccountsListResponse | null>(null);
  const [startDate, setStartDate] = useState(today);
  const [preview, setPreview] = useState<ManagementCutoverPreviewResponse | null>(null);
  const [checkedInputs, setCheckedInputs] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<{ date: string; lines: SumLine[]; stake: number; till: number } | null>(null);
  const request = useRef(0);

  useEffect(() => { openFor(workerId); }, [openFor, workerId]);

  useEffect(() => {
    let cancelled = false;
    void counter.managementAccounts({ reportAccessToken }).then((result) => {
      if (cancelled) return;
      if (result.success) setData(result.data);
      else setError(result.error);
    });
    return () => { cancelled = true; };
  }, [reportAccessToken]);

  const moneyAccounts = useMemo(() => (data?.accounts ?? []).filter((account) => !account.inTransit &&
    account.active && (bankInUse || account.kind !== 'BANK')), [data, bankInUse]);
  const suggestions = preview?.suggestedBalances ?? [];
  const taken = new Set([
    ...(data?.accounts ?? []).map((account) => account.ledgerAccountId),
    ...suggestions.map((row) => row.ledgerAccountId),
  ]);
  const otherAccounts = (data?.ledgerAccounts ?? []).filter((account) =>
    ['ASSET', 'LIABILITY', 'EQUITY'].includes(account.accountClass)
    && account.accountSubtype !== 'CASH'
    && account.code !== 'OPENING_EQUITY'
    // Debts with a record behind them: none recorded means none to open with.
    && !['AR', 'AP_TRADE', 'AP_BILLS', 'CUSTOMER_CREDITS', 'INVENTORY'].includes(account.code)
    && !taken.has(account.id));
  const isOwed = (ledgerAccountId: string) =>
    data?.ledgerAccounts.find((account) => account.id === ledgerAccountId)?.normalBalance === 'CREDIT';

  // One list feeds the sum on screen, the check and the start, so the three
  // can't disagree.
  const lines = [
    ...moneyAccounts.map((account) => ({
      id: account.ledgerAccountId, label: account.name, amountPesewas: toPesewas(money[account.id]),
    })),
    ...suggestions.map((row) => ({
      id: row.ledgerAccountId,
      label: row.label,
      amountPesewas: row.locked || records[row.ledgerAccountId] == null
        ? row.amountPesewas : toPesewas(records[row.ledgerAccountId]),
    })),
    ...otherAccounts.map((account) => ({
      id: account.id, label: account.name, amountPesewas: toPesewas(other[account.id]),
    })),
  ].filter((line) => line.amountPesewas > 0);
  const balances = lines.map((line) => ({ ledgerAccountId: line.id, amountPesewas: line.amountPesewas }));
  const sumLines = lines.map((line) => ({
    ...line, amountPesewas: isOwed(line.id) ? -line.amountPesewas : line.amountPesewas,
  }));
  const stake = sumLines.reduce((sum, line) => sum + line.amountPesewas, 0);
  const moneyTotal = moneyAccounts.reduce((sum, account) => sum + toPesewas(money[account.id]), 0);
  const badMoney = moneyAccounts.some((account) => isBad(money[account.id]));
  const badOther = otherAccounts.some((account) => isBad(other[account.id]))
    || suggestions.some((row) => !row.locked && isBad(records[row.ledgerAccountId]));

  const inputs = JSON.stringify([startDate, balances]);

  async function check() {
    const id = ++request.current;
    const result = await counter.managementCutoverPreview({ cutoverDate: startDate, balances, reportAccessToken });
    if (id !== request.current) return;
    if (!result.success) {
      setPreview(null);
      setError(result.error);
      return;
    }
    setPreview(result.data);
    setCheckedInputs(inputs);
  }

  // Re-check whenever a figure changes, so what stands in the way always
  // describes what Start would do.
  const running = !!data?.dataQuality.cutoverDate;
  useEffect(() => {
    if (!data || running || started) return;
    const timer = window.setTimeout(() => { void check(); }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputs, data, running, started]);

  async function sealPriorDay() {
    if (!preview) return;
    setError(null);
    const result = await counter.periodSeal(preview.priorDate);
    if (!result.success) return setError(result.error);
    await check();
  }

  async function start() {
    setBusy(true);
    setError(null);
    const result = await counter.managementCutoverActivate({
      cutoverDate: startDate, balances, pin, notes: 'Started through Start the books',
    });
    setBusy(false);
    setPin('');
    if (!result.success) {
      setError(readable(result.error));
      // A payment taken meanwhile changes what Counter's records say.
      void check();
      return;
    }
    const till = moneyAccounts.find((account) => account.kind === 'TILL');
    setStarted({ date: startDate, lines: sumLines, stake, till: till ? toPesewas(money[till.id]) : 0 });
    clear();
  }

  function go(next: BooksStep) {
    setError(null);
    setStep(next);
  }

  // The first check goes out before Counter has told us its own figures, so a
  // mismatch then is ours, not the shop's.
  const known = suggestions.some((row) => row.locked);
  const checked = !!preview && known;
  const checkIsFresh = checkedInputs === inputs;
  const blocking = (preview?.issues ?? []).filter((issue) => issue.severity === 'BLOCKING'
    && !['OPENING_INVENTORY_MISMATCH', 'OPENING_DEBT_MISMATCH'].includes(issue.code));
  const mismatched = checkIsFresh && (preview?.issues ?? []).some((issue) => issue.severity === 'BLOCKING'
    && ['OPENING_INVENTORY_MISMATCH', 'OPENING_DEBT_MISMATCH'].includes(issue.code));
  const warnings = (preview?.issues ?? []).filter((issue) => issue.severity !== 'BLOCKING');
  const canStart = checked && checkIsFresh && blocking.length === 0 && !mismatched && !badMoney && !badOther;

  if (started) {
    return (
      <Page onExit={onExit}>
        <FeedbackBanner tone="success">Your books have started, from {day(started.date)}.</FeedbackBanner>
        <section aria-label="What the shop started with" className="panel p-5">
          <h3 className="text-base font-semibold mb-3">What the shop started with</h3>
          <SumTable lines={started.lines} stake={started.stake} />
        </section>
        <section aria-label="What happens now" className="panel p-5">
          <h3 className="text-base font-semibold mb-3">What happens now</h3>
          <ol className="list-decimal pl-5 space-y-2 text-sm">
            <li>Open the first shift with {formatMoneyWithCurrency(started.till)} in the till.</li>
            <li>Sell as usual. Every sale, delivery and payment goes into the books by itself.</li>
            <li>Look at Reports → Money to see what you can spend and whether the shop made a profit.</li>
          </ol>
          <Button variant="primary" className="mt-4" onClick={onExit}>See the shop's money</Button>
        </section>
      </Page>
    );
  }

  if (!data) {
    return (
      <Page onExit={onExit}>
        {error ? <FeedbackBanner>{error}</FeedbackBanner> : <ReportSkeleton label="Reading the shop's records…" />}
      </Page>
    );
  }

  if (data.dataQuality.cutoverDate) {
    return (
      <Page onExit={onExit}>
        <FeedbackBanner tone="success">
          The books have been running since {day(data.dataQuality.cutoverDate)}. There is nothing more to do here.
        </FeedbackBanner>
      </Page>
    );
  }

  return (
    <Page onExit={onExit}>
      <ol aria-label="Steps" className="grid grid-cols-3 gap-2">
        {([1, 2, 3] as const).map((n) => (
          <li key={n} aria-current={n === step ? 'step' : undefined}
            className={`border-t-4 pt-2 text-sm ${n <= step ? 'border-accent' : 'border-border'} ${n === step ? 'font-semibold text-text-primary' : 'text-text-secondary'}`}>
            {n}. {STEPS[n]}
          </li>
        ))}
      </ol>

      {step === 1 && (
        <section aria-label="Get ready" className="panel p-5 flex flex-col gap-4">
          <p className="text-sm text-text-secondary">
            Starting the books writes down what the shop has and owes today. From then on every sale, bill and
            payment is added to it, so profit and cash are real figures instead of estimates. Do it in the
            morning, before the first shift.
          </p>
          <label className="text-sm">
            <span className="block text-text-secondary mb-1">Start the books on</span>
            <Input className="max-w-48" type="date" value={startDate} max={today()}
              onChange={(e) => { if (e.target.value) setStartDate(e.target.value); }} />
          </label>
          {!checked && !error && <p className="text-sm text-text-secondary">Checking the shop's records…</p>}
          {checked && blocking.length === 0 && (
            <p className="text-sm text-success">Nothing stands in the way.</p>
          )}
          {checked && blocking.length > 0 && (
            <ul aria-label="Do these first" className="space-y-2">
              {blocking.map((issue) => (
                <li key={`${issue.code}-${issue.message}`} className="rounded-lg text-sm border border-danger/40 bg-danger/5 p-3">
                  <div>{readable(issue.message)}</div>
                  {issue.code === 'PRIOR_DAY_NOT_SEALED' && preview && (
                    <>
                      <p className="text-xs text-text-secondary mt-1">Sealing locks that day, so nobody can change it afterwards.</p>
                      <Button size="sm" className="mt-2" onClick={() => void sealPriorDay()}>
                        Seal {day(preview.priorDate)}
                      </Button>
                    </>
                  )}
                  {issue.code === 'OPEN_SHIFTS' && (
                    <p className="text-xs text-text-secondary mt-1">
                      Close every shift, your own too. Then come back from the open-shift screen:
                      Management access → Reports → Money.
                    </p>
                  )}
                  {issue.code === 'RECENT_STOCKTAKE_REQUIRED' && (
                    <>
                      <p className="text-xs text-text-secondary mt-1">
                        Count in the evening, after the last sale, and start the books the next morning. If a count
                        today finds a difference, the books can't start until tomorrow.
                      </p>
                      {onOpenStocktake && (
                        <Button size="sm" className="mt-2" onClick={onOpenStocktake}>Open Stocktake</Button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {checked && warnings.map((issue) => (
            <FeedbackBanner key={issue.code} tone="warning">{readable(issue.message)}</FeedbackBanner>
          ))}
          {error && <FeedbackBanner>{readable(error)}</FeedbackBanner>}
          <div>
            <Button variant="primary" disabled={!checked || blocking.length > 0} onClick={() => go(2)}>
              Next: count the money
            </Button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section aria-label="Count the money" className="panel p-5 flex flex-col gap-4">
          <p className="text-sm text-text-secondary">
            Count what is in each place right now and type it here. Leave a place blank if it is empty.
          </p>
          <div className="grid @xl:grid-cols-2 @4xl:grid-cols-3 gap-3 items-start">
            {moneyAccounts.map((account) => (
              <AmountField key={account.id} label={account.name} value={money[account.id] ?? ''}
                onChange={(value) => setAmount('money', account.id, value)} />
            ))}
          </div>
          <p className="text-sm">
            All the money together: <span className="font-mono tnum font-semibold">{formatMoneyWithCurrency(moneyTotal)}</span>
          </p>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => go(1)}>Back</Button>
            <Button variant="primary" disabled={badMoney} onClick={() => go(3)}>Next: check the figures</Button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section aria-label="Check and start" className="panel p-5 flex flex-col gap-4">
          <p className="text-sm text-text-secondary">
            This is what the shop has, less what it owes. What is left is your stake in the shop.
          </p>
          {/* Without Counter's own figures the sum would be wrong, not just unfinished. */}
          {checked ? <SumTable lines={sumLines} stake={stake} />
            : !error && <p className="text-sm text-text-secondary">Checking the shop's records…</p>}
          {suggestions.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-text-secondary">Where the stock and debt figures come from</summary>
              <ul className="mt-2 space-y-1 text-text-secondary">
                {suggestions.map((row) => (
                  <li key={row.ledgerAccountId}><span className="text-text-primary">{row.label}:</span> {readable(row.note)}</li>
                ))}
              </ul>
            </details>
          )}
          {suggestions.some((row) => !row.locked) && (
            <div className="grid @xl:grid-cols-2 @4xl:grid-cols-3 gap-3 items-start">
              {suggestions.filter((row) => !row.locked).map((row) => (
                <AmountField key={row.ledgerAccountId} label={row.label} note={row.note}
                  value={records[row.ledgerAccountId] ?? formatMoney(row.amountPesewas)}
                  onChange={(value) => setAmount('records', row.ledgerAccountId, value)} />
              ))}
            </div>
          )}
          {otherAccounts.length > 0 && (
            <details className="text-sm" open={badOther || undefined}>
              <summary className="cursor-pointer text-text-secondary">
                Add loans, deposits or equipment, if the shop has them
              </summary>
              <div className="grid @xl:grid-cols-2 @4xl:grid-cols-3 gap-3 mt-3 items-start">
                {otherAccounts.map((account) => (
                  <AmountField key={account.id} label={account.name} value={other[account.id] ?? ''}
                    onChange={(value) => setAmount('other', account.id, value)} />
                ))}
              </div>
            </details>
          )}

          {checked && blocking.length > 0 && (
            <FeedbackBanner tone="warning">
              Something needs doing first: {readable(blocking[0]!.message)} Go back to step 1.
            </FeedbackBanner>
          )}
          <p className="text-sm text-text-secondary">
            Check the figures before you start. They can't be changed here afterwards.
          </p>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
            event.preventDefault();
            if (canStart && pin.length >= 4 && !busy) void start();
          }}>
            <label className="text-sm">
              <span className="block text-text-secondary mb-1">Your PIN</span>
              <Input className="font-mono tnum w-36" type="password" inputMode="numeric" maxLength={6}
                value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            </label>
            <Button type="button" disabled={busy} onClick={() => go(2)}>Back</Button>
            <Button type="submit" variant="primary" disabled={!canStart || pin.length < 4 || busy}>
              {busy ? 'Starting…' : 'Start the books'}
            </Button>
          </form>
          {error && <FeedbackBanner>{readable(error)}</FeedbackBanner>}
        </section>
      )}
    </Page>
  );
}

function Page({ children, onExit }: { children: ReactNode; onExit: () => void }) {
  return (
    <div className="flex flex-col gap-5 w-full max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Start the books</h2>
        <Button onClick={onExit}>Back to Money</Button>
      </div>
      {children}
    </div>
  );
}

function AmountField({ label, value, note, onChange }: {
  label: string; value: string; note?: string; onChange: (value: string) => void;
}) {
  const bad = isBad(value);
  return (
    <label className="text-sm">
      {label}
      <Input className="mt-1 font-mono tnum" inputMode="decimal" placeholder="0.00" value={value}
        aria-invalid={bad || undefined} onChange={(e) => onChange(e.target.value)} />
      {bad && <span role="alert" className="block text-xs text-danger mt-1">Type an amount like 250 or 250.50.</span>}
      {note && <span className="block text-xs text-text-secondary mt-1">{note}</span>}
    </label>
  );
}

function SumTable({ lines, stake }: { lines: SumLine[]; stake: number }) {
  return (
    <dl className="max-w-xl text-sm">
      {lines.map((line) => (
        <div key={line.id} className="flex justify-between gap-4 border-b border-border-subtle py-2">
          <dt>{line.label}</dt>
          <dd className="font-mono tnum">
            {line.amountPesewas < 0 ? '− ' : ''}{formatMoneyWithCurrency(Math.abs(line.amountPesewas))}
          </dd>
        </div>
      ))}
      <div className="flex justify-between gap-4 py-3 text-base font-semibold">
        <dt>{stake >= 0 ? 'Your stake in the shop' : 'The shop owes more than it has, by'}</dt>
        <dd className={`font-mono tnum ${stake < 0 ? 'text-danger' : ''}`}>{formatMoneyWithCurrency(Math.abs(stake))}</dd>
      </div>
    </dl>
  );
}
