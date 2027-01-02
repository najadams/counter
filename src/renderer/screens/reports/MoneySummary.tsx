// The owner's money in everyday words. Every card is one sentence and one sum
// that adds up down the page, and each figure says what it is where it stands.
// Write for a shop owner who has never kept books: no assets, equity, COGS,
// accrual or reconcile on these screens.

import type { ReactNode } from 'react';
import type {
  ManagementCashflowResponse, ManagementIncomeStatementResponse, ManagementKeptAndFree,
  ManagementLine, ManagementObligationsResponse, ManagementPositionResponse,
} from '../../../shared/types/ipc';
import { formatMoneyWithCurrency as money } from '../../../shared/lib/money';
import { Button } from '../../components/ui/button';
import { formatDate } from '../../lib/dates';
import { moneyWord } from '../../lib/moneyWords';

/** A YYYY-MM-DD as "1 Jan 2027". */
export const day = (iso: string): string => formatDate(`${iso}T12:00:00`);

export interface SumLine {
  label: string;
  /** Signed: a figure taken away is negative. */
  amountPesewas: number;
  help?: string;
  onSource?: () => void;
  /** Adds up the lines above it. */
  subtotal?: boolean;
  /** Zero is worth saying here. Other zero lines are left out. */
  always?: boolean;
}

export function MoneyCard({ title, answer, children }: { title: string; answer: string; children?: ReactNode }) {
  return (
    <section className="panel p-5 flex flex-col gap-4 break-inside-avoid">
      <div>
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        <p className="text-lg mt-2">{answer}</p>
      </div>
      {children}
    </section>
  );
}

function Amount({ value }: { value: number }) {
  return (
    <span className="font-mono tnum whitespace-nowrap">
      {value < 0 ? '− ' : ''}{money(Math.abs(value))}
    </span>
  );
}

/** Lines that add up to `total`. */
export function Sum({ title, lines, total }: { title?: string; lines: SumLine[]; total?: SumLine }) {
  const shown = lines.filter((line) => line.always || line.subtotal || line.amountPesewas !== 0);
  return (
    <div>
      {title && <h3 className="text-sm font-semibold text-text-secondary mb-1">{title}</h3>}
      <dl className="text-sm">
        {shown.map((line, i) => (
          <div key={`${line.label}-${i}`}
            className={`flex justify-between gap-4 border-b border-border-subtle py-2 ${line.subtotal ? 'font-semibold' : ''}`}>
            <dt>
              {line.label}
              {line.help && <span className="block text-xs font-normal text-text-secondary">{line.help}</span>}
            </dt>
            <dd className="text-right">
              <Amount value={line.amountPesewas} />
              {line.onSource && (
                <Button variant="link" className="block ml-auto text-xs print:hidden"
                  aria-label={`See entries for ${line.label}`} onClick={line.onSource}>See entries</Button>
              )}
            </dd>
          </div>
        ))}
        {total && (
          <div className="flex justify-between gap-4 py-3 text-base font-semibold">
            <dt>
              {total.label}
              {total.help && <span className="block text-xs font-normal text-text-secondary">{total.help}</span>}
            </dt>
            <dd className={total.amountPesewas < 0 ? 'text-danger' : ''}><Amount value={total.amountPesewas} /></dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function StartBooksButton({ onStartBooks }: { onStartBooks?: () => void }) {
  return onStartBooks ? (
    <div>
      <Button variant="primary" size="sm" className="print:hidden" onClick={onStartBooks}>Start the books</Button>
    </div>
  ) : null;
}

export function SpendCard({ data, onStartBooks }: { data: ManagementKeptAndFree | null; onStartBooks?: () => void }) {
  const title = 'How much can I spend?';
  if (!data) {
    return (
      <MoneyCard title={title}
        answer="Shown once the shop's books have started. Until then Counter doesn't know how much money is in the till, the safe or MoMo.">
        <StartBooksButton onStartBooks={onStartBooks} />
      </MoneyCard>
    );
  }
  const free = data.freeCashAfter30DaysPesewas;
  return (
    <MoneyCard title={title} answer={free >= 0
      ? `${money(free)} is safe to spend. The rest is needed for bills in the next 30 days.`
      : `Nothing is safe to spend. The bills coming are ${money(-free)} more than the money you have.`}>
      <Sum
        lines={[
          {
            label: 'Money you have now', amountPesewas: data.cashOnHandPesewas, always: true,
            help: data.notCountedRecentlyPesewas > 0
              ? `${money(data.notCountedRecentlyPesewas)} of this hasn't been counted recently, so it may be wrong.`
              : 'In the till, the safe, the bank and MoMo.',
          },
          { label: 'Late bills', amountPesewas: -data.overdueBillsPesewas, help: 'The day to pay has passed.' },
          { label: 'Bills with no date', amountPesewas: -data.undatedBillsPesewas, help: 'Nobody has said when to pay these.' },
          { label: 'Tax to pay', amountPesewas: -data.taxOwedPesewas, help: 'Collected from customers for the government.' },
          { label: 'Bills to pay in the next 30 days', amountPesewas: -data.dueNext30DaysPesewas, always: true },
        ]}
        total={{ label: free >= 0 ? 'Safe to spend' : 'Short by', amountPesewas: free }}
      />
      {data.cashAccounts.some((account) => account.amountPesewas !== 0) && (
        <Sum title="Where the money is" lines={data.cashAccounts.map((account) => ({
          label: account.label, amountPesewas: account.amountPesewas, help: account.note ?? undefined,
        }))} />
      )}
    </MoneyCard>
  );
}

export function KeptCard({ data }: { data: ManagementKeptAndFree }) {
  const kept = data.profitKeptPesewas;
  const since = day(data.cutoverDate);
  return (
    <MoneyCard title="How much profit has stayed in the shop?" answer={kept >= 0
      ? `${money(kept)} since ${since}, when the books started.`
      : `The shop has gone down by ${money(-kept)} since ${since}. Losses and what you took out are more than the profit.`}>
      <Sum
        lines={[
          { label: 'All profit since then', amountPesewas: data.profitSinceCutoverPesewas, always: true },
          { label: 'You took out', amountPesewas: -data.ownerDrawingsPesewas, always: true, help: 'Money the owner took for personal use.' },
        ]}
        total={{ label: 'Stayed in the shop', amountPesewas: kept }}
      />
      <p className="text-sm text-text-secondary">
        This is not all cash. Some of it has been spent on stock, or is still owed by customers.
      </p>
    </MoneyCard>
  );
}

type Source = (code: string) => () => void;

const named = (lines: ManagementLine[], sign: 1 | -1, source?: Source): SumLine[] => lines.map((line) => ({
  label: moneyWord(line.code, line.label), amountPesewas: sign * line.amountPesewas, onSource: source?.(line.code),
}));

/** `source` lists every cost by name with its entries; without it costs are one line. */
export function ProfitCard({ data, source }: { data: ManagementIncomeStatementResponse; source?: Source }) {
  const a = data.accrual;
  const profit = a.netManagementProfitPesewas;
  const change = profit - a.comparisonNetManagementProfitPesewas;
  const period = data.fromDate === data.toDate ? `on ${day(data.fromDate)}` : `from ${day(data.fromDate)} to ${day(data.toDate)}`;
  const answer = (profit > 0 ? `You made ${money(profit)} profit ${period}.`
    : profit < 0 ? `You lost ${money(-profit)} ${period}.`
    : `No profit and no loss ${period}.`)
    + (a.comparisonNetManagementProfitPesewas !== 0 && change !== 0
      ? ` That is ${money(Math.abs(change))} ${change > 0 ? 'better' : 'worse'} than ${data.fromDate === data.toDate ? 'the day before' : 'the same number of days before'}.` : '');
  const costs = source
    ? [...named(a.operatingExpenseLines, -1, source), ...named(a.inventoryLossLines, -1, source)]
    : [
      { label: 'Running costs', amountPesewas: -a.operatingExpensesPesewas, always: true, help: 'Rent, wages, transport, light and so on.' },
      { label: 'Goods lost', amountPesewas: -a.inventoryLossesPesewas, help: 'Broken, expired, missing, stolen or used by staff.' },
    ];
  return (
    <MoneyCard title="Did the shop make a profit?" answer={answer}>
      <Sum
        lines={[
          {
            label: 'Sales', amountPesewas: a.netSalesPesewas, always: true,
            help: 'Everything sold, even if the customer will pay later.', onSource: source?.('SALES_NET'),
          },
          { label: 'What those goods cost you', amountPesewas: -a.cogsPesewas, always: true, onSource: source?.('COGS') },
          { label: 'Left from sales', amountPesewas: a.grossProfitPesewas, subtotal: true },
          { label: 'Other money earned', amountPesewas: a.otherOperatingIncomePesewas, help: 'Delivery fees, extra goods found at stocktake and so on.' },
          ...costs,
          { label: 'Equipment wearing out', amountPesewas: -a.depreciationPesewas },
          { label: 'Loan interest and bank charges', amountPesewas: -a.financeCostsPesewas },
          { label: 'Income tax', amountPesewas: -a.incomeTaxExpensePesewas },
        ]}
        total={{ label: profit < 0 ? 'Loss' : 'Profit', amountPesewas: profit }}
      />
    </MoneyCard>
  );
}

/** What came in and went out while trading, beside the profit. */
export function TradingMoneyCard({ data }: { data: ManagementIncomeStatementResponse }) {
  const c = data.cash;
  const left = c.cashOperatingSurplusPesewas;
  return (
    <MoneyCard title="Did the money come in too?" answer={left >= 0
      ? `Trading brought in ${money(left)} more than it paid out.`
      : `Trading paid out ${money(-left)} more than it brought in.`}>
      <Sum
        lines={[
          { label: 'Customers paid you', amountPesewas: c.customerCashReceivedPesewas, always: true, help: 'For sales now, and for old debts, less cash given back for returned goods.' },
          { label: 'You paid suppliers', amountPesewas: -c.inventoryCashPaidPesewas, always: true },
          { label: 'You paid running costs', amountPesewas: -c.operatingExpensesPaidPesewas, always: true },
          { label: 'You paid tax', amountPesewas: -c.taxPaidPesewas },
        ]}
        total={{ label: 'Money left from trading', amountPesewas: left }}
      />
      <p className="text-sm text-text-secondary">
        This is different from profit when customers buy now and pay later, or when you buy stock you haven&apos;t sold yet.
      </p>
    </MoneyCard>
  );
}

const isMoneyPlace = (line: ManagementLine) => line.code.startsWith('CASH_');

/** `source` also shows how the stake is made up, with the entries behind each line. */
export function WorthCard({ data, source }: { data: ManagementPositionResponse; source?: Source }) {
  const title = 'What is the shop worth to me?';
  const cash = data.assets.lines.filter(isMoneyPlace).reduce((sum, line) => sum + line.amountPesewas, 0);
  const stake = data.equity.totalPesewas;
  const lines: SumLine[] = [
    ...(data.legacyEstimate ? [] : source
      ? named(data.assets.lines.filter(isMoneyPlace), 1, source)
      : [{ label: 'Money you have', amountPesewas: cash, always: true }]),
    ...named(data.assets.lines.filter((line) => !isMoneyPlace(line)), 1, data.legacyEstimate ? undefined : source),
    ...named(data.liabilities.lines, -1, data.legacyEstimate ? undefined : source),
  ];
  if (data.legacyEstimate) {
    return (
      <MoneyCard title={title} answer="Not known until the books start, because Counter doesn't know how much money there is. This is the rest.">
        <Sum lines={lines} total={{ label: 'Left after debts, without the money', amountPesewas: stake }} />
      </MoneyCard>
    );
  }
  return (
    <MoneyCard title={title} answer={stake >= 0
      ? `${money(stake)}. If every customer paid you, and you paid everyone you owe, this much would be yours in money and stock.`
      : `The shop owes ${money(-stake)} more than it has.`}>
      {!data.integrityOk && (
        <p className="text-sm text-danger">These figures don&apos;t add up. Tell whoever looks after Counter for you.</p>
      )}
      <Sum lines={lines} total={{ label: 'Your stake in the shop', amountPesewas: stake }} />
      {source && (
        <Sum title="How your stake got here"
          lines={data.equity.lines.map((line) => ({
            label: moneyWord(line.code, line.label), amountPesewas: line.amountPesewas,
            onSource: line.code === 'CURRENT_EARNINGS' ? undefined : source(line.code),
          }))}
          total={{ label: 'Your stake now', amountPesewas: stake }} />
      )}
    </MoneyCard>
  );
}

/** Money at the start, what moved it, money at the end. */
export function MoneyMovedCard({ data, children }: { data: ManagementCashflowResponse; children?: ReactNode }) {
  const title = 'Where did the money go?';
  if (!data.dataQuality.cutoverDate) {
    return (
      <MoneyCard title={title}
        answer="Not known until the books start. Counter knows what was sold, but not what is in the till, the safe or MoMo." />
    );
  }
  const change = data.endingCashPesewas - data.openingCashPesewas;
  return (
    <MoneyCard title={title} answer={`You have ${money(data.endingCashPesewas)}. ${change === 0
      ? 'That is the same as at the start.'
      : `That is ${money(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than at the start.`}`}>
      {!data.integrityOk && (
        <p className="text-sm text-danger">These figures don&apos;t add up. Tell whoever looks after Counter for you.</p>
      )}
      <Sum
        lines={[
          { label: 'Money at the start', amountPesewas: data.openingCashPesewas, always: true },
          { label: 'From running the shop', amountPesewas: data.operatingPesewas, always: true, help: 'Money from customers, less suppliers, costs and tax paid.' },
          { label: 'Equipment bought or sold', amountPesewas: data.investingPesewas },
          { label: 'Loans and your own money', amountPesewas: data.financingPesewas, help: 'Loans received or paid back, and money you put in or took out.' },
        ]}
        total={{ label: 'Money at the end', amountPesewas: data.endingCashPesewas }}
      />
      {children}
    </MoneyCard>
  );
}

export function billsAnswer(data: ManagementObligationsResponse): string {
  if (data.totalOutstandingPesewas === 0) return 'You owe nobody.';
  return `You owe ${money(data.totalOutstandingPesewas)} in all. `
    + (data.overduePesewas > 0 ? `${money(data.overduePesewas)} of it is late.` : 'Nothing is late.');
}

export function BillsSum({ data }: { data: ManagementObligationsResponse }) {
  const undated = data.rows.filter((row) => !row.dueDate).reduce((sum, row) => sum + row.outstandingPesewas, 0);
  const next8To30 = data.dueNext30DaysPesewas - data.dueNext7DaysPesewas;
  const later = data.totalOutstandingPesewas - data.overduePesewas - data.dueNext30DaysPesewas - undated;
  return (
    <Sum
      lines={[
        { label: 'Late', amountPesewas: data.overduePesewas, always: true },
        { label: 'In the next 7 days', amountPesewas: data.dueNext7DaysPesewas, always: true },
        { label: 'In 8 to 30 days', amountPesewas: next8To30, always: true },
        { label: 'After 30 days', amountPesewas: later },
        { label: 'No date set', amountPesewas: undated },
      ]}
      total={{ label: 'You owe', amountPesewas: data.totalOutstandingPesewas }}
    />
  );
}

function BillsCard({ data, onOpenBills }: { data: ManagementObligationsResponse; onOpenBills?: () => void }) {
  const next = data.rows.filter((row) => row.dueDate)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))[0];
  return (
    <MoneyCard title="Who do I have to pay?" answer={billsAnswer(data)}>
      {data.totalOutstandingPesewas > 0 && <BillsSum data={data} />}
      {next && (
        <p className="text-sm text-text-secondary">
          First to pay: {next.creditorName}, {money(next.outstandingPesewas)}, {(next.daysUntilDue ?? 0) < 0 ? 'was due' : 'by'} {day(next.dueDate!)}.
        </p>
      )}
      {onOpenBills && data.rows.length > 0 && (
        <div><Button size="sm" onClick={onOpenBills}>See and pay bills</Button></div>
      )}
    </MoneyCard>
  );
}

/** Says when a figure may drop: a sale counts until its void is approved. */
export function WaitingVoidsNote({ data }: { data: ManagementPositionResponse['waitingVoids'] }) {
  if (data.count === 0) return null;
  const one = data.count === 1;
  return (
    <p role="status" className="panel p-4 text-sm border-warning">
      <strong>{one ? '1 sale' : `${data.count} sales`} worth {money(data.totalPesewas)} {one ? 'is' : 'are'} waiting to be cancelled.</strong>{' '}
      {one ? 'It still counts' : 'They still count'} in these figures until the void is approved. Decide on Home, or under Management access if you have no shift open.
    </p>
  );
}

export function MoneySummary({ profit, position, obligations, onStartBooks, onOpenBills }: {
  profit: ManagementIncomeStatementResponse;
  position: ManagementPositionResponse;
  obligations: ManagementObligationsResponse;
  onStartBooks?: () => void;
  onOpenBills?: () => void;
}) {
  return (
    <>
      <WaitingVoidsNote data={position.waitingVoids} />
      <div className="grid items-start gap-5 @4xl:grid-cols-2">
        <SpendCard data={position.keptAndFree} onStartBooks={onStartBooks} />
        <ProfitCard data={profit} />
        <WorthCard data={position} />
        <BillsCard data={obligations} onOpenBills={onOpenBills} />
        {position.keptAndFree && <KeptCard data={position.keptAndFree} />}
        <MoneyCard title="Why is profit not the same as money?"
          answer="You can make a profit and still have an empty till.">
          <ul className="list-disc pl-5 text-sm text-text-secondary space-y-1">
            <li>When a customer buys now and pays later, you have profit but no money yet.</li>
            <li>When you buy stock, money goes out, but it is not a cost until the stock is sold.</li>
            <li>When you pay back a loan or take money for yourself, money goes out but profit stays the same.</li>
          </ul>
        </MoneyCard>
      </div>
    </>
  );
}
