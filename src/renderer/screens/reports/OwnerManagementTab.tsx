import { useEffect, useRef, useState } from 'react';
import { counter } from '../../lib/ipc';
import { formatMoneyWithCurrency, parseCedisToPesewas } from '../../../shared/lib/money';
import { useBankInUse } from '../../store/paymentSettings';
import type {
  IpcResponse,
  ManagementCashflowResponse,
  ManagementConcentrationResponse,
  ManagementDataQuality,
  ManagementDownsideResponse,
  ManagementIncomeStatementResponse,
  ManagementAccountsListResponse,
  ManagementObligationsResponse,
  ManagementPositionResponse,
  ManagementRiskConfigResponse,
  ManagementFixedAssetsListResponse,
  ManagementDrilldownRequest,
  ManagementDrilldownResponse,
  ManagementScenarioDrivers,
  ManagementSavedScenario,
  ManagementShadowResponse,
} from '../../../shared/types/ipc';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { MoneyOnTheWay } from '../../components/MoneyOnTheWay';
import { DateRangePicker, useReportRange } from '../../components/DateRangePicker';
import { buildCsvFilename, exportRowsAsCsv, pesewasToCsvNumber } from '../../lib/csv';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { Input } from '../../components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { ReportSkeleton } from '../../components/ReportSkeleton';
import { codeLabel, paymentLabel } from '../../lib/labels';
import { billWord, driverWord, moneyWord } from '../../lib/moneyWords';
import {
  BillsSum, KeptCard, MoneyCard, MoneyMovedCard, MoneySummary, ProfitCard, SpendCard, Sum, TradingMoneyCard,
  WaitingVoidsNote,  WorthCard, billsAnswer, day,
} from './MoneySummary';

export type OwnerManagementView =
  | 'summary' | 'profit' | 'position' | 'cash'
  | 'obligations' | 'concentration' | 'downside';

interface LoadedPack {
  profit: ManagementIncomeStatementResponse;
  position: ManagementPositionResponse;
  cash: ManagementCashflowResponse;
  obligations: ManagementObligationsResponse;
  concentration: ManagementConcentrationResponse;
  downside: ManagementDownsideResponse;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function OwnerManagementTab({ view, reportAccessToken, onStartBooks, onOpenBills }: {
  view: OwnerManagementView;
  reportAccessToken: string;
  /** Opens the Start the books page. */
  onStartBooks?: () => void;
  onOpenBills?: () => void;
}) {
  const [range, setRange] = useReportRange();
  const [pickedDate, setAsOfDate] = useState(today);
  // The summary has one date control: what the shop has is as of the last day.
  const asOfDate = view !== 'summary' ? pickedDate : range.toDate < today() ? range.toDate : today();
  const [pin, setPin] = useState('');
  const [preset, setPreset] = useState<ManagementDownsideResponse['preset']>('MILD');
  const [horizonDays, setHorizonDays] = useState<30 | 90 | 180>(90);
  const [customDrivers, setCustomDrivers] = useState<ManagementScenarioDrivers>({
    salesVolumeChangeBps: -1000,
    sellingPriceChangeBps: 0,
    cogsChangeBps: 500,
    fixedExpenseChangeBps: 500,
    variableExpenseChangeBps: 500,
    collectionChangeBps: -1000,
    badDebtBps: 0,
    additionalInventoryLossBps: 100,
    removeTopCustomer: false,
    removeTopProduct: false,
  });
  const [data, setData] = useState<Partial<LoadedPack> | null>(null);
  const [accountData, setAccountData] = useState<ManagementAccountsListResponse | null>(null);
  const [riskConfig, setRiskConfig] = useState<ManagementRiskConfigResponse | null>(null);
  const [fixedAssets, setFixedAssets] = useState<ManagementFixedAssetsListResponse | null>(null);
  const [shadow, setShadow] = useState<ManagementShadowResponse | null>(null);
  const [drilldown, setDrilldown] = useState<ManagementDrilldownResponse | null>(null);
  const [drilldownError, setDrilldownError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bankInUse = useBankInUse();
  const latestLoad = useRef(0);

  async function load() {
    if (!range.fromDate || !range.toDate || !asOfDate) return;
    const turn = ++latestLoad.current;
    const stale = () => turn !== latestLoad.current;
    setLoading(true);
    setError(null);
    const rangeReq = { ...range, reportAccessToken };
    const asOfReq = { asOfDate, reportAccessToken };
    if (view === 'summary') {
      const [profit, position, obligations, accounts, assets, shadowStatus] = await Promise.all([
        counter.managementIncomeStatement(rangeReq),
        counter.managementPosition(asOfReq),
        counter.managementObligations(asOfReq),
        counter.managementAccounts({ reportAccessToken }),
        counter.managementFixedAssets({ reportAccessToken }),
        counter.managementShadowStatus({ reportAccessToken }),
      ] as const);
      if (stale()) return;
      if (!profit.success || !position.success || !obligations.success || !accounts.success) {
        const failed = [profit, position, obligations, accounts].find((result) => !result.success);
        setData(null);
        setError(failed && !failed.success ? failed.error : 'The money report could not be made.');
      } else {
        setAccountData(accounts.data);
        if (assets.success) setFixedAssets(assets.data);
        if (shadowStatus.success) setShadow(shadowStatus.data);
        setData({ profit: profit.data, position: position.data, obligations: obligations.data });
      }
      setLoading(false);
      return;
    }
    const response =
      view === 'profit' ? await counter.managementIncomeStatement(rangeReq)
      : view === 'position' ? await counter.managementPosition(asOfReq)
      : view === 'cash' ? await counter.managementCashflow(rangeReq)
      : view === 'obligations' ? await counter.managementObligations(asOfReq)
      : view === 'concentration' ? await counter.managementConcentration(rangeReq)
      : await counter.managementDownside({
          ...asOfReq, preset, horizonDays,
          drivers: preset === 'CUSTOM' ? customDrivers : undefined,
        });
    if (stale()) return;
    setLoading(false);
    if (!response.success) {
      setData(null);
      setError(response.error);
      return;
    }
    setData({ [view]: response.data });
    const [accounts, risks, assets, shadowStatus] = await Promise.all([
      counter.managementAccounts({ reportAccessToken }),
      counter.managementRiskConfig({ reportAccessToken }),
      counter.managementFixedAssets({ reportAccessToken }),
      counter.managementShadowStatus({ reportAccessToken }),
    ] as const);
    if (accounts.success) setAccountData(accounts.data);
    if (risks.success) setRiskConfig(risks.data);
    if (assets.success) setFixedAssets(assets.data);
    if (shadowStatus.success) setShadow(shadowStatus.data);
  }

  async function openDrilldown(req: Omit<ManagementDrilldownRequest, 'reportAccessToken'>) {
    setDrilldownError(null);
    const result = await counter.managementDrilldown({ ...req, reportAccessToken });
    if (!result.success) {
      setDrilldown(null);
      setDrilldownError(result.error);
      return;
    }
    setDrilldown(result.data);
  }

  /** Everything the printed report and the CSV hold, whatever is on screen. */
  async function loadFullReport(): Promise<LoadedPack | null> {
    setLoading(true);
    const [profit, position, cash, obligations, concentration, downside] = await Promise.all([
      counter.managementIncomeStatement({ ...range, reportAccessToken }),
      counter.managementPosition({ asOfDate, reportAccessToken }),
      counter.managementCashflow({ ...range, reportAccessToken }),
      counter.managementObligations({ asOfDate, reportAccessToken }),
      counter.managementConcentration({ ...range, reportAccessToken }),
      counter.managementDownside({ asOfDate, reportAccessToken, preset, horizonDays, drivers: preset === 'CUSTOM' ? customDrivers : undefined }),
    ] as const);
    setLoading(false);
    if (!profit.success || !position.success || !cash.success || !obligations.success
        || !concentration.success || !downside.success) {
      setError('The full report could not be made. Try again.');
      return null;
    }
    return {
      profit: profit.data, position: position.data, cash: cash.data,
      obligations: obligations.data, concentration: concentration.data, downside: downside.data,
    };
  }

  async function printMonthlyPack() {
    const full = await loadFullReport();
    if (!full) return;
    setData(full);
    const audited = await counter.reportsAuditAction({
      reportAccessToken, action: 'PRINT', report: 'OWNER_MANAGEMENT_PACK',
    });
    if (!audited.success) { setError(audited.error); return; }
    window.setTimeout(() => window.print(), 50);
  }

  async function exportCurrentPack() {
    const pack = view === 'summary' ? await loadFullReport() : data;
    if (!pack) return;
    const audited = await counter.reportsAuditAction({
      reportAccessToken, action: 'EXPORT', report: 'OWNER_MANAGEMENT_PACK',
    });
    if (!audited.success) { setError(audited.error); return; }
    exportPackCsv(pack, range.fromDate, range.toDate);
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [view, reportAccessToken, range.fromDate, range.toDate, asOfDate, preset, horizonDays]);
  useEffect(() => { setPin(''); }, [view]);

  const quality = data
    ? Object.values(data).find(Boolean)?.dataQuality
    : null;

  return (
    <div className="flex flex-col gap-5">
      <section className="panel p-4 flex flex-wrap items-end gap-3">
        {(view === 'summary' || view === 'profit' || view === 'cash' || view === 'concentration') && (
          <DateRangePicker value={range} onChange={(next) => { setRange(next); setData(null); }} />
        )}
        {(view === 'position' || view === 'obligations' || view === 'downside') && (
          <label>
            <span className="block text-text-secondary text-sm mb-1">On this day</span>
            <Input className="font-mono" type="date" value={pickedDate}
              onChange={(e) => { setAsOfDate(e.target.value); setData(null); }} />
          </label>
        )}
        {view === 'downside' && (
          <>
            <label>
              <span className="block text-text-secondary text-sm mb-1">What if…</span>
              <NativeSelect value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)}>
                <option value="BASELINE">Things stay as they are</option>
                <option value="MILD">Things get a bit worse</option>
                <option value="SEVERE">Things get much worse</option>
                <option value="TOP_DEPENDENCY">You lose your biggest customer</option>
                <option value="CUSTOM">Choose the changes yourself</option>
              </NativeSelect>
            </label>
            <label>
              <span className="block text-text-secondary text-sm mb-1">Look ahead</span>
              <NativeSelect value={horizonDays}
                onChange={(e) => setHorizonDays(Number(e.target.value) as 30 | 90 | 180)}>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={180}>180 days</option>
              </NativeSelect>
            </label>
          </>
        )}
        {view === 'downside' && preset === 'CUSTOM' && (
          <div className="basis-full grid grid-cols-2 @2xl:grid-cols-4 gap-2">
            {([
              'salesVolumeChangeBps',
              'sellingPriceChangeBps',
              'cogsChangeBps',
              'fixedExpenseChangeBps',
              'variableExpenseChangeBps',
              'collectionChangeBps',
              'badDebtBps',
              'additionalInventoryLossBps',
            ] as const).map((key) => (
              <label key={key} className="text-xs text-text-secondary">
                {driverWord(key)} (%)
                <Input className="mt-1 px-2" type="number" step="0.1" value={customDrivers[key] / 100}
                  onChange={(e) => setCustomDrivers((current) => ({
                    ...current, [key]: Math.round(Number(e.target.value) * 100),
                  }))} />
              </label>
            ))}
          </div>
        )}
        {(view === 'obligations' || view === 'concentration' || view === 'downside') && (
          <label>
          <span className="block text-text-secondary text-xs mb-1">PIN for changes</span>
          <Input className="font-mono tnum w-64" type="password" inputMode="numeric" value={pin} maxLength={6}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="Only needed to change something" />
        </label>
        )}
        <Button variant="primary" onClick={() => void load()} disabled={loading}>
          {loading ? 'Working it out…' : 'Refresh'}
        </Button>
        {data && (
          <>
            <Button onClick={() => void exportCurrentPack()}>
              Save for accountant (CSV)
            </Button>
            <Button onClick={() => void printMonthlyPack()}>
              Print full report
            </Button>
          </>
        )}
      </section>

      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {quality && (
        <QualityBanner
          quality={quality}
          onFixCutover={onStartBooks}
        />
      )}
      {(drilldown || drilldownError) && (
        <DrilldownPanel data={drilldown} error={drilldownError} onClose={() => {
          setDrilldown(null); setDrilldownError(null);
        }} />
      )}
      {loading && !data && <ReportSkeleton label="Working it out…" />}
      {!data && !loading && (
        <section className="panel p-6 text-text-tertiary text-sm">
          Nothing to show for these dates.
        </section>
      )}
      <div className={view === 'summary' ? 'contents print:hidden' : 'contents'}>
      {view === 'summary' && data?.profit && data.position && data.obligations && (
        <MoneySummary profit={data.profit} position={data.position} obligations={data.obligations}
          onStartBooks={onStartBooks} onOpenBills={onOpenBills} />
      )}
      {view === 'profit' && data?.profit && <ProfitView data={data.profit} onDrilldown={openDrilldown} />}
      {view === 'position' && data?.position && (
        <PositionView data={data.position} onStartBooks={onStartBooks} onDrilldown={openDrilldown} />
      )}
      {view === 'cash' && data?.cash && <CashView data={data.cash} onDrilldown={openDrilldown} />}
      {view === 'obligations' && data?.obligations && (
        <ObligationsView
          data={data.obligations}
          compact={false}
          pin={pin}
          accounts={withoutIdleBank(accountData?.accounts ?? [], bankInUse).filter((account) => !account.inTransit)}
          onPaid={load}
          onPinConsumed={() => setPin('')}
          onDrilldown={openDrilldown}
        />
      )}
      {data?.concentration && view === 'concentration' && (
        <ConcentrationView
          data={data.concentration}
          compact={false}
          pin={pin}
          onRefresh={load}
          onPinConsumed={() => setPin('')}
        />
      )}
      {data?.downside && view === 'downside' && <DownsideView data={data.downside} compact={false} pin={pin} riskConfig={riskConfig} onRefresh={load} onPinConsumed={() => setPin('')} onUseScenario={(scenario) => {
        setPreset('CUSTOM'); setHorizonDays(scenario.horizonDays);
        setCustomDrivers(scenario.drivers as unknown as ManagementScenarioDrivers); setData(null);
      }} />}
      {view === 'summary' && data && accountData && (
        <FinancialControls
          pin={pin}
          onPinChange={setPin}
          onPinConsumed={() => setPin('')}
          data={accountData}
          fixedAssets={fixedAssets?.assets ?? []}
          shadow={shadow}
          onRefresh={async () => {
            const [accounts, assets, shadowStatus] = await Promise.all([
              counter.managementAccounts({ reportAccessToken }), counter.managementFixedAssets({ reportAccessToken }),
              counter.managementShadowStatus({ reportAccessToken }),
            ] as const);
            if (accounts.success) setAccountData(accounts.data);
            else setError(accounts.error);
            if (assets.success) setFixedAssets(assets.data);
            if (shadowStatus.success) setShadow(shadowStatus.data);
          }}
        />
      )}
      </div>
      {view === 'summary' && data?.profit && data.position && data.cash && data.obligations
        && data.concentration && data.downside && (
        <div className="hidden print:block">
          <h1 className="text-2xl mb-1">Counter: the shop's money</h1>
          <p className="text-sm mb-5">{day(range.fromDate)} to {day(range.toDate)} · what the shop has on {day(asOfDate)}</p>
          <ProfitView data={data.profit} onDrilldown={openDrilldown} />
          <PositionView data={data.position} onDrilldown={openDrilldown} />
          <CashView data={data.cash} onDrilldown={openDrilldown} />
          <ObligationsView data={data.obligations} compact pin={pin} accounts={[]} onPaid={load} onPinConsumed={() => setPin('')} onDrilldown={openDrilldown} />
          <ConcentrationView data={data.concentration} compact pin={pin} onRefresh={load} onPinConsumed={() => setPin('')} />
          <DownsideView data={data.downside} compact pin={pin} riskConfig={riskConfig} onRefresh={load} onPinConsumed={() => setPin('')} onUseScenario={() => undefined} />
        </div>
      )}
    </div>
  );
}

function FinancialControls({ pin, data, fixedAssets, shadow, onRefresh, onPinChange, onPinConsumed }: {
  pin: string;
  onPinChange: (pin: string) => void;
  data: ManagementAccountsListResponse;
  fixedAssets: ManagementFixedAssetsListResponse['assets'];
  shadow: ManagementShadowResponse | null;
  onRefresh: () => Promise<void>;
  onPinConsumed: () => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [accountName, setAccountName] = useState('');
  const [accountKind, setAccountKind] = useState<'TILL' | 'SAFE' | 'BANK' | 'MOMO' | 'OTHER_CASH'>('BANK');
  const [provider, setProvider] = useState('');
  const [masked, setMasked] = useState('');
  const [editAccountId, setEditAccountId] = useState(data.accounts[0]?.id ?? '');
  const editAccount = data.accounts.find((account) => account.id === editAccountId);
  const [editAccountName, setEditAccountName] = useState(editAccount?.name ?? '');
  const [editProvider, setEditProvider] = useState(editAccount?.provider ?? '');
  const [editMasked, setEditMasked] = useState(editAccount?.maskedIdentifier ?? '');
  const [editActive, setEditActive] = useState(editAccount?.active ?? true);
  const [mapMethod, setMapMethod] = useState('CASH');
  const [mapDirection, setMapDirection] = useState<'IN' | 'OUT'>('IN');
  const [mapAccountId, setMapAccountId] = useState(data.accounts[0]?.id ?? '');
  const [fromId, setFromId] = useState(data.accounts[0]?.id ?? '');
  const [toId, setToId] = useState(data.accounts[1]?.id ?? '');
  const [transferAmount, setTransferAmount] = useState('');
  const [reconcileId, setReconcileId] = useState(data.accounts[0]?.id ?? '');
  const [observed, setObserved] = useState('');
  const [expenseCategory, setExpenseCategory] = useState('RENT');
  const [expensePayee, setExpensePayee] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseDueDate, setExpenseDueDate] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [loanKind, setLoanKind] = useState<'BANK_LOAN' | 'OWNER_LOAN' | 'LEASE' | 'OTHER'>('BANK_LOAN');
  const [loanCreditor, setLoanCreditor] = useState('');
  const [loanPrincipal, setLoanPrincipal] = useState('');
  const [loanStartDate, setLoanStartDate] = useState(today);
  const [loanReceivedAccountId, setLoanReceivedAccountId] = useState(data.accounts[0]?.id ?? '');
  const [loanScheduleCsv, setLoanScheduleCsv] = useState('');
  const [assetName, setAssetName] = useState('');
  const [assetClass, setAssetClass] = useState('EQUIPMENT');
  const [assetCost, setAssetCost] = useState('');
  const [assetDate, setAssetDate] = useState(today);
  const [assetLife, setAssetLife] = useState('');
  const [assetAccountId, setAssetAccountId] = useState('');
  const [assetVendor, setAssetVendor] = useState('');
  const [assetDueDate, setAssetDueDate] = useState('');
  const activeAssets = fixedAssets.filter((asset) => !asset.disposedAt);
  const [manageAssetId, setManageAssetId] = useState(activeAssets[0]?.id ?? '');
  const [assetActionDate, setAssetActionDate] = useState(today);
  const [assetProceeds, setAssetProceeds] = useState('');
  const [assetProceedsAccountId, setAssetProceedsAccountId] = useState(data.accounts[0]?.id ?? '');
  const [capitalAccountId, setCapitalAccountId] = useState(data.accounts[0]?.id ?? '');
  const [capitalAmount, setCapitalAmount] = useState('');
  const [transferFee, setTransferFee] = useState('');
  const [transferDate, setTransferDate] = useState(today);
  const [transferSlip, setTransferSlip] = useState('');
  const [carriedBy, setCarriedBy] = useState('');
  const [alreadyInBank, setAlreadyInBank] = useState(false);
  const [moves, setMoves] = useState(0);
  const cutoverActive = data.dataQuality.cutoverDate != null;
  const bankInUse = useBankInUse();
  const places = withoutIdleBank(data.accounts, bankInUse);
  const moneyAccounts = places.filter((account) => !account.inTransit);
  const kindOf = (id: string) => data.accounts.find((account) => account.id === id)?.kind;
  const cashToBank = kindOf(toId) === 'BANK' && ['TILL', 'SAFE', 'OTHER_CASH'].includes(kindOf(fromId) ?? '');
  const needsCarrier = cashToBank && !alreadyInBank;
  const fee = parseCedisToPesewas(transferFee.trim() || '0');

  async function runMutation<T>(operation: () => Promise<IpcResponse<T>>): Promise<IpcResponse<T>> {
    if (pin.length < 4) {
      setFailed(true);
      return { success: false, error: 'Type your PIN here first. Nothing was changed.' };
    }
    try {
      const result = await operation();
      setFailed(!result.success);
      return result;
    } finally { onPinConsumed(); }
  }

  async function createAccount() {
    const result = await runMutation(() => counter.managementCreateAccount({
      name: accountName, kind: accountKind, provider: provider || null,
      maskedIdentifier: masked || null, pin,
    }));
    if (!result.success) return setMessage(result.error);
    setMessage(`${result.data.name} created.`);
    setAccountName('');
    await onRefresh();
  }

  async function saveAccount() {
    if (!editAccount) return;
    const result = await runMutation(() => counter.managementUpdateAccount({
      financialAccountId: editAccount.id,
      name: editAccountName,
      provider: editProvider || null,
      maskedIdentifier: editMasked || null,
      allowNegative: editAccount.allowNegative,
      active: editActive,
      pin,
    }));
    setMessage(result.success ? `${result.data.name} updated.` : result.error);
    if (result.success) await onRefresh();
  }

  async function saveMapping() {
    const result = await runMutation(() => counter.managementMapAccount({
      paymentMethod: mapMethod, direction: mapDirection,
      financialAccountId: mapAccountId, pin,
    }));
    setMessage(result.success ? 'Saved.' : result.error);
    if (result.success) await onRefresh();
  }

  async function transfer() {
    const amountPesewas = Math.round(Number(transferAmount) * 100);
    const result = await runMutation(() => counter.managementTransfer({
      fromFinancialAccountId: fromId, toFinancialAccountId: toId,
      amountPesewas, feePesewas: fee ?? 0,
      // Today's moves take the time they are entered; a past day, its midday.
      occurredAt: transferDate === today() ? undefined : `${transferDate}T12:00:00.000Z`,
      reference: transferSlip.trim() || null,
      carriedBy: needsCarrier ? carriedBy.trim() : null,
      alreadyInBank: cashToBank && alreadyInBank,
      pin,
    }));
    setMessage(!result.success ? result.error
      : result.data.status === 'ON_THE_WAY' ? 'Recorded. It is on the way until someone confirms it reached the bank.'
        : 'Money moved.');
    if (result.success) {
      setTransferAmount('');
      setTransferFee('');
      setTransferSlip('');
      setMoves((n) => n + 1);
      await onRefresh();
    }
  }

  async function reconcile() {
    const observedPesewas = Math.round(Number(observed) * 100);
    const result = await runMutation(() => counter.managementReconcileAccount({
      financialAccountId: reconcileId, observedPesewas, pin,
    }));
    setMessage(result.success
      ? result.data.variancePesewas === 0 ? 'Count saved. It matches the records.'
        : `Count saved. There was ${formatMoneyWithCurrency(Math.abs(result.data.variancePesewas))} ${result.data.variancePesewas < 0 ? 'less' : 'more'} than the records said.`
      : result.error);
    if (result.success) {
      setObserved('');
      await onRefresh();
    }
  }

  async function toggleShadow(enabled: boolean) {
    const result = await runMutation(() => counter.managementSetShadow({ enabled, pin }));
    setMessage(result.success
      ? enabled ? 'Shadow ledger started. Operational events will now be dual-posted for comparison.' : 'Shadow ledger stopped.'
      : result.error);
    if (result.success) await onRefresh();
  }

  async function createExpense() {
    const result = await runMutation(() => counter.managementCreateExpense({
      category: expenseCategory,
      payee: expensePayee || null,
      incurredDate: today(),
      dueDate: expenseDueDate || null,
      amountPesewas: Math.round(Number(expenseAmount) * 100),
      financialAccountId: expenseAccountId || null,
      pin,
    }));
    if (!result.success) return setMessage(result.error);
    setMessage(expenseAccountId ? 'Cost saved.' : 'Bill saved. It is now in Bills owed.');
    setExpenseAmount('');
    setExpensePayee('');
    await onRefresh();
  }

  async function createLoan() {
    const schedule = loanScheduleCsv.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [dueDate = '', principal = '', interest = '0'] = line.split(',').map((value) => value.trim());
        return {
          dueDate,
          principalPesewas: Math.round(Number(principal) * 100),
          interestPesewas: Math.round(Number(interest) * 100),
        };
      });
    const result = await runMutation(() => counter.managementCreateLoan({
      kind: loanKind,
      creditorName: loanCreditor,
      originalPrincipalPesewas: Math.round(Number(loanPrincipal) * 100),
      receivedFinancialAccountId: loanReceivedAccountId || null,
      startDate: loanStartDate,
      schedule,
      pin,
    }));
    if (!result.success) return setMessage(result.error);
    setMessage(`Loan saved, with ${result.data.obligationIds.length} payment${result.data.obligationIds.length === 1 ? '' : 's'} to make.`);
    setLoanCreditor('');
    setLoanPrincipal('');
    setLoanScheduleCsv('');
    await onRefresh();
  }

  async function createAsset() {
    const result = await runMutation(() => counter.managementCreateFixedAsset({
      name: assetName,
      assetClass,
      acquiredDate: assetDate,
      costPesewas: Math.round(Number(assetCost) * 100),
      usefulLifeMonths: assetLife ? Number(assetLife) : null,
      sourceFinancialAccountId: assetAccountId || null,
      vendorName: assetVendor || null,
      dueDate: assetAccountId ? null : assetDueDate || null,
      pin,
    }));
    if (!result.success) return setMessage(result.error);
    setMessage(`${assetName} saved.`);
    setAssetName('');
    setAssetCost('');
    setAssetVendor('');
    setAssetDueDate('');
    await onRefresh();
  }

  async function depreciateAsset() {
    const result = await runMutation(() => counter.managementDepreciateFixedAsset({
      fixedAssetId: manageAssetId, throughDate: assetActionDate, pin,
    }));
    setMessage(result.success
      ? `${formatMoneyWithCurrency(result.data.depreciationPesewas)} of wear recorded.`
      : result.error);
    if (result.success) await onRefresh();
  }

  async function disposeAsset() {
    const proceedsPesewas = Math.round(Number(assetProceeds || 0) * 100);
    const result = await runMutation(() => counter.managementDisposeFixedAsset({
      fixedAssetId: manageAssetId,
      disposedDate: assetActionDate,
      proceedsPesewas,
      receivingFinancialAccountId: proceedsPesewas > 0 ? assetProceedsAccountId : null,
      pin,
    }));
    setMessage(result.success
      ? `Saved. You ${result.data.gainLossPesewas < 0 ? 'lost' : 'gained'} ${formatMoneyWithCurrency(Math.abs(result.data.gainLossPesewas))} on it.`
      : result.error);
    if (result.success) {
      setAssetProceeds('');
      await onRefresh();
    }
  }

  async function addOwnerCapital() {
    const result = await runMutation(() => counter.managementOwnerContribution({
      financialAccountId: capitalAccountId,
      amountPesewas: Math.round(Number(capitalAmount) * 100),
      pin,
    }));
    if (!result.success) return setMessage(result.error);
    setMessage('Saved. Your own money is not counted as profit.');
    setCapitalAmount('');
    await onRefresh();
  }

  return (
    <>
    <MoneyOnTheWay reload={moves} onChanged={() => void onRefresh()} />
    <MoneyCard title="Record money" answer="Write down costs, and money you move, count or put in. Each one needs your PIN, at the bottom of the screen.">
      <div className="grid @4xl:grid-cols-2 gap-4">
        <ControlBox title="Add a cost or a bill">
          <div className="grid grid-cols-2 gap-2">
            <NativeSelect className="px-2" value={expenseCategory} onChange={(e) => setExpenseCategory(e.target.value)}>
              {['RENT', 'UTILITIES', 'TRANSPORT', 'SUPPLIES', 'COMMS', 'REPAIRS',
                'BANK_FEES', 'STAFF_WAGES', 'STAFF_ADVANCE', 'COMMISSION',
                'STAFF_WELFARE', 'OTHER', 'INTEREST', 'INCOME_TAX']
                .map((category) => <option key={category} value={category}>{moneyWord(category)}</option>)}
            </NativeSelect>
            <Input className="px-2" value={expensePayee} onChange={(e) => setExpensePayee(e.target.value)}
              placeholder="Who is it for?" />
            <Input className="px-2" value={expenseAmount} onChange={(e) => setExpenseAmount(e.target.value)}
              placeholder="Amount (GHS)" inputMode="decimal" />
            <label className="text-xs text-text-secondary">Pay by<Input className="px-2 mt-1" type="date" value={expenseDueDate} onChange={(e) => setExpenseDueDate(e.target.value)} /></label>
            <NativeSelect className="col-span-2 px-2" value={expenseAccountId} onChange={(e) => setExpenseAccountId(e.target.value)}>
              <option value="">Not paid yet</option>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>Paid from {account.name}</option>)}
            </NativeSelect>
          </div>
          <Button className="mt-2" onClick={() => void createExpense()} disabled={!(Number(expenseAmount) > 0)}>Save cost</Button>
        </ControlBox>

        <ControlBox title="Move money from one place to another">
          <div className="grid grid-cols-1 @xl:grid-cols-3 gap-2">
            <NativeSelect className="px-2" value={fromId} onChange={(e) => setFromId(e.target.value)}>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </NativeSelect>
            <NativeSelect className="px-2" value={toId} onChange={(e) => setToId(e.target.value)}>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </NativeSelect>
            <Input className="px-2" value={transferAmount} onChange={(e) => setTransferAmount(e.target.value)}
              inputMode="decimal" placeholder="Amount (GHS)" />
          </div>
          <div className="grid grid-cols-1 @xl:grid-cols-3 gap-2 mt-2">
            <label className="text-xs text-text-secondary">Charge, if any (GHS)<Input className="px-2 mt-1" value={transferFee} onChange={(e) => setTransferFee(e.target.value)} inputMode="decimal" placeholder="0.00" /></label>
            <label className="text-xs text-text-secondary">Date<Input className="px-2 mt-1" type="date" max={today()} value={transferDate} onChange={(e) => setTransferDate(e.target.value)} /></label>
            <label className="text-xs text-text-secondary">Slip or transaction number<Input className="px-2 mt-1" value={transferSlip} onChange={(e) => setTransferSlip(e.target.value)} /></label>
          </div>
          {cashToBank && (
            <div className="mt-2 flex flex-col gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={alreadyInBank} onChange={(e) => setAlreadyInBank(e.target.checked)} /> It is already in the bank
              </label>
              {!alreadyInBank && (
                <label className="text-xs text-text-secondary">Who is taking it to the bank?<Input className="px-2 mt-1" value={carriedBy} onChange={(e) => setCarriedBy(e.target.value)} /></label>
              )}
            </div>
          )}
          <Button className="mt-2" onClick={() => void transfer()}
            disabled={fromId === toId || !(Number(transferAmount) > 0) || fee == null || !transferDate || (needsCarrier && !carriedBy.trim())}>Move money</Button>
        </ControlBox>

        <ControlBox title="Count the money in a place">
          <div className="grid grid-cols-1 @xl:grid-cols-2 gap-2">
            <NativeSelect className="px-2" value={reconcileId} onChange={(e) => setReconcileId(e.target.value)}>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </NativeSelect>
            <Input className="px-2" value={observed} onChange={(e) => setObserved(e.target.value)}
              inputMode="decimal" placeholder="What you counted (GHS)" />
          </div>
          <Button className="mt-2" onClick={() => void reconcile()} disabled={!observed.trim() || !(Number(observed) >= 0)}>Save count</Button>
        </ControlBox>

        <ControlBox title="Put your own money in">
          <div className="grid grid-cols-2 gap-2">
            <NativeSelect className="px-2" value={capitalAccountId} onChange={(e) => setCapitalAccountId(e.target.value)}>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </NativeSelect>
            <Input className="px-2" value={capitalAmount} onChange={(e) => setCapitalAmount(e.target.value)}
              inputMode="decimal" placeholder="Amount (GHS)" />
          </div>
          <Button className="mt-2" onClick={() => void addOwnerCapital()} disabled={!(Number(capitalAmount) > 0)}>Save</Button>
        </ControlBox>
      </div>

      <details>
        <summary className="cursor-pointer text-sm font-semibold mb-3">Loans, equipment and the places you keep money</summary>
      <div className="grid @4xl:grid-cols-2 gap-4">
        <ControlBox title="Places you keep money">
          <div className="space-y-2 mb-3">
            {places.filter((account) => !account.inTransit || account.balancePesewas !== 0).map((account) => (
              <div key={account.id} className="flex justify-between gap-3 text-sm border-b border-border-subtle pb-2">
                <span>{account.name} <span className="text-text-tertiary">({codeLabel(account.kind)})</span></span>
                {cutoverActive
                  ? <span className="font-mono">{formatMoneyWithCurrency(account.balancePesewas)}</span>
                  : <span className="text-text-secondary">Not counted yet</span>}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input className="px-2" value={accountName} onChange={(e) => setAccountName(e.target.value)}
              placeholder="Name" />
            <NativeSelect className="px-2" value={accountKind} onChange={(e) => setAccountKind(e.target.value as typeof accountKind)}>
              <option value="TILL">Till</option><option value="SAFE">Safe</option>
              <option value="BANK">Bank</option><option value="MOMO">MoMo</option>
              <option value="OTHER_CASH">Other cash</option>
            </NativeSelect>
            <Input className="px-2" value={provider} onChange={(e) => setProvider(e.target.value)}
              placeholder="Bank or network" />
            <Input className="px-2" value={masked} onChange={(e) => setMasked(e.target.value)}
              placeholder="Last 4 digits" />
          </div>
          <Button className="mt-2" onClick={() => void createAccount()} disabled={!accountName.trim()}>Add place</Button>
        </ControlBox>

        <ControlBox title="Rename a place, or stop using it">
          <div className="grid grid-cols-2 gap-2">
            <NativeSelect className="col-span-2 px-2" value={editAccountId} onChange={(e) => {
              const next = data.accounts.find((account) => account.id === e.target.value);
              setEditAccountId(e.target.value);
              setEditAccountName(next?.name ?? '');
              setEditProvider(next?.provider ?? '');
              setEditMasked(next?.maskedIdentifier ?? '');
              setEditActive(next?.active ?? true);
            }}>
              {data.accounts.filter((account) => !account.inTransit).map((account) => <option key={account.id} value={account.id}>{account.name}{account.active ? '' : ' — not in use'}</option>)}
            </NativeSelect>
            <Input className="px-2" value={editAccountName} onChange={(e) => setEditAccountName(e.target.value)}
              placeholder="Name" />
            <Input className="px-2" value={editProvider} onChange={(e) => setEditProvider(e.target.value)}
              placeholder="Bank or network" />
            <Input className="px-2" value={editMasked} onChange={(e) => setEditMasked(e.target.value)}
              placeholder="Last 4 digits" />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} /> In use
            </label>
          </div>
          <Button className="mt-2" onClick={() => void saveAccount()} disabled={!editAccount || !editAccountName.trim()}>Save place</Button>
          <p className="text-xs text-text-tertiary mt-2">To stop using a place, empty it first, close any shift using it, and send its payments somewhere else.</p>
        </ControlBox>

        <ControlBox title="Where each kind of payment goes">
          <div className="grid grid-cols-1 @xl:grid-cols-3 gap-2">
            <NativeSelect className="px-2" value={mapMethod} onChange={(e) => setMapMethod(e.target.value)}>
              {['CASH', 'MOMO_MTN', 'MOMO_VODAFONE', 'MOMO_AIRTELTIGO', 'BANK_TRANSFER']
                .filter((method) => bankInUse || method !== 'BANK_TRANSFER')
                .map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}
            </NativeSelect>
            <NativeSelect className="px-2" value={mapDirection} onChange={(e) => setMapDirection(e.target.value as 'IN' | 'OUT')}>
              <option value="IN">Money coming in</option><option value="OUT">Money going out</option>
            </NativeSelect>
            <NativeSelect className="px-2" value={mapAccountId} onChange={(e) => setMapAccountId(e.target.value)}>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </NativeSelect>
          </div>
          <Button className="mt-2" onClick={() => void saveMapping()}>Save</Button>
        </ControlBox>

        <ControlBox title="Add a loan">
          <div className="grid grid-cols-2 gap-2">
            <NativeSelect className="px-2" value={loanKind} onChange={(e) => setLoanKind(e.target.value as typeof loanKind)}>
              <option value="BANK_LOAN">Bank loan</option><option value="OWNER_LOAN">Loan from the owner</option>
              <option value="LEASE">Hire or lease</option><option value="OTHER">Other</option>
            </NativeSelect>
            <Input className="px-2" value={loanCreditor} onChange={(e) => setLoanCreditor(e.target.value)}
              placeholder="Who lent it?" />
            <Input className="px-2" value={loanPrincipal} onChange={(e) => setLoanPrincipal(e.target.value)}
              placeholder="Amount borrowed (GHS)" inputMode="decimal" />
            <label className="text-xs text-text-secondary">Loan started<Input className="px-2 mt-1" type="date" value={loanStartDate} onChange={(e) => setLoanStartDate(e.target.value)} /></label>
            <NativeSelect className="col-span-2 px-2" value={loanReceivedAccountId} onChange={(e) => setLoanReceivedAccountId(e.target.value)}>
              <option value="">Old loan, no money coming in now</option>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>Money goes into {account.name}</option>)}
            </NativeSelect>
            <Textarea className="col-span-2 min-h-24 font-mono text-xs px-2" value={loanScheduleCsv} onChange={(e) => setLoanScheduleCsv(e.target.value)}
              placeholder={'One payment on each line: date, loan, interest\n2027-08-31, 1000.00, 75.00'} />
          </div>
          <Button className="mt-2" onClick={() => void createLoan()}
            disabled={!loanCreditor.trim() || !(Number(loanPrincipal) > 0) || !loanScheduleCsv.trim()}>Save loan</Button>
        </ControlBox>

        <ControlBox title="Add equipment you bought">
          <div className="grid grid-cols-2 gap-2">
            <Input className="px-2" value={assetName} onChange={(e) => setAssetName(e.target.value)}
              placeholder="What is it?" />
            <Input className="px-2" value={assetClass} onChange={(e) => setAssetClass(e.target.value)}
              placeholder="Kind" />
            <Input className="px-2" value={assetCost} onChange={(e) => setAssetCost(e.target.value)}
              placeholder="What it cost (GHS)" inputMode="decimal" />
            <label className="text-xs text-text-secondary">Bought on<Input className="px-2 mt-1" type="date" value={assetDate} onChange={(e) => setAssetDate(e.target.value)} /></label>
            <Input className="px-2" value={assetLife} onChange={(e) => setAssetLife(e.target.value)}
              placeholder="Months it will last" inputMode="numeric" />
            <NativeSelect className="px-2" value={assetAccountId} onChange={(e) => setAssetAccountId(e.target.value)}>
              <option value="">Not paid yet</option>
              {moneyAccounts.map((account) => <option key={account.id} value={account.id}>Pay from {account.name}</option>)}
            </NativeSelect>
            {!assetAccountId && (
              <>
                <Input className="px-2" value={assetVendor} onChange={(e) => setAssetVendor(e.target.value)}
                  placeholder="Who sold it?" />
                <label className="text-xs text-text-secondary">Pay by<Input className="px-2 mt-1" type="date" value={assetDueDate} onChange={(e) => setAssetDueDate(e.target.value)} /></label>
              </>
            )}
          </div>
          <Button className="mt-2" onClick={() => void createAsset()}
            disabled={!assetName.trim() || !(Number(assetCost) > 0) || (!assetAccountId && !assetDueDate)}>Save equipment</Button>
        </ControlBox>

        <ControlBox title="Equipment: wear, or selling it">
          {activeAssets.length === 0 ? (
            <p className="text-sm text-text-tertiary">No equipment recorded.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <NativeSelect className="col-span-2 px-2" value={manageAssetId} onChange={(e) => setManageAssetId(e.target.value)}>
                  {activeAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.name} — worth {formatMoneyWithCurrency(asset.carryingValuePesewas)}
                    </option>
                  ))}
                </NativeSelect>
                <label className="text-xs text-text-secondary">Date<Input className="px-2 mt-1" type="date" value={assetActionDate} onChange={(e) => setAssetActionDate(e.target.value)} /></label>
                <Input className="px-2" value={assetProceeds} onChange={(e) => setAssetProceeds(e.target.value)}
                  placeholder="Sold for (GHS)" inputMode="decimal" />
                <NativeSelect className="col-span-2 px-2" value={assetProceedsAccountId} onChange={(e) => setAssetProceedsAccountId(e.target.value)}>
                  {moneyAccounts.filter((account) => account.active).map((account) => (
                    <option key={account.id} value={account.id}>Money goes into {account.name}</option>
                  ))}
                </NativeSelect>
              </div>
              <div className="flex gap-2 mt-2">
                <Button onClick={() => void depreciateAsset()}>
                  Record wear up to this date
                </Button>
                <Button variant="danger" onClick={() => void disposeAsset()}>
                  Sell or throw away
                </Button>
              </div>
            </>
          )}
        </ControlBox>
      </div>
      </details>

      {!cutoverActive && (
        <details>
          <summary className="cursor-pointer text-sm text-text-secondary mb-3">For support: shadow check</summary>
        <ControlBox title="Shadow verification">
          <p className="text-sm text-text-secondary mb-3">
            Dual-post normal sales and stock events before cutover. Shadow journals stay outside official statements.
          </p>
          <div className="text-sm mb-2">
            Status: <span className={shadow?.status === 'PASS' ? 'text-success' : shadow?.status === 'FAIL' ? 'text-danger' : 'text-text-tertiary'}>
              {shadow?.status ?? 'NOT RUNNING'}
            </span>
            {shadow?.startedAt && ` · since ${shadow.startedAt.slice(0, 10)}`}
          </div>
          {shadow && <div className="text-xs text-text-secondary mb-2">
            {shadow.salesChecked} sale(s) and {shadow.stockMovementsChecked} stock movement(s) checked.
          </div>}
          {shadow?.issues.map((issue) => (
            <div key={issue.code} className="text-xs text-danger">{issue.message}</div>
          ))}
          <Button className="mt-2" onClick={() => void toggleShadow(!shadow?.enabled)}>
            {shadow?.enabled ? 'Stop shadow run' : 'Start shadow run'}
          </Button>
        </ControlBox>
        </details>
      )}
      {/* Stays on screen while the boxes above scroll, so the PIN and the
          answer to a button are never five screens away from it. */}
      <div className="sticky bottom-3 z-10 panel p-3 flex flex-wrap items-center gap-3 print:hidden">
        <label className="flex items-center gap-2 text-sm">
          PIN for changes
          <Input className="font-mono tnum w-32" type="password" inputMode="numeric" value={pin} maxLength={6}
            onChange={(e) => onPinChange(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        </label>
        {message && (
          <FeedbackBanner tone={failed ? 'error' : 'success'} className="flex-1 min-w-60">{message}</FeedbackBanner>
        )}
      </div>
    </MoneyCard>
    </>
  );
}

function ControlBox({ title, children, id }: {
  title: string; children: React.ReactNode; id?: string;
}) {
  return (
    <div id={id} className="rounded-lg bg-bg-deep border border-border p-4 scroll-mt-4">
      <h3 className="text-base font-semibold text-text-primary mb-3">{title}</h3>
      {children}
    </div>
  );
}

// The banner answers one question: can the owner trust the numbers below it?
//
// It used to print every issue as an identical red bullet, so the single item
// that needed doing sat among six that did not, and a shop that simply trades
// daily saw a permanent wall of red. A warning nobody can ever clear is one
// nobody reads. So: the blocking items lead and carry the action, the hygiene
// warnings fold away behind a count, and an ordinary open trading day is
// stated plainly rather than flagged.
function QualityBanner({ quality, onFixCutover }: {
  quality: ManagementDataQuality;
  onFixCutover?: () => void;
}) {
  const blocking = quality.issues.filter((issue) => issue.severity === 'BLOCKING');
  const watch = quality.issues.filter((issue) => issue.severity !== 'BLOCKING');
  const needsCutover = blocking.some((issue) => issue.code === 'CUTOVER_NOT_ACTIVE');

  const tone = blocking.length > 0
    ? 'border-danger/50 bg-danger/10'
    : watch.length > 0
      ? 'border-warning/50 bg-warning/10'
      : quality.status === 'COMPLETE'
        ? 'border-success/50 bg-success/10'
        : 'border-border bg-bg-surface';

  const headline = blocking.length > 0
    ? (needsCutover ? 'Figures are estimates until the books start' : 'Figures need attention')
    : watch.length > 0
      ? `Figures are usable — ${watch.length} thing${watch.length === 1 ? '' : 's'} to keep an eye on`
      : quality.status === 'COMPLETE'
        ? 'These figures are complete'
        : 'Today is still going, so these figures will change';

  const detail = blocking.length > 0
    ? (needsCutover
        ? 'Profit and sales come from recorded takings. Counter doesn\'t know yet how much money the shop has.'
        : 'Some figures below cannot be relied on until these are put right.')
    : quality.cutoverDate
      ? `The books have run since ${day(quality.cutoverDate)}.`
      : 'Figures from before the books started are estimates.';

  return (
    <section className={`rounded-lg border p-4 ${tone}`}>
      <div className="font-semibold">{headline}</div>
      <div className="text-sm text-text-secondary mt-1">{detail}</div>

      {blocking.length > 0 && (
        <ul className="mt-3 pl-5 list-disc text-sm space-y-1">
          {blocking.map((issue) => (
            <li key={`${issue.code}-${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      )}

      {needsCutover && onFixCutover && (
        <Button variant="primary" size="sm" className="mt-3 print:hidden" onClick={onFixCutover}>
          Start the books
        </Button>
      )}

      {watch.length > 0 && (
        <details className="mt-3 text-sm text-text-secondary">
          <summary className="cursor-pointer">
            {watch.length} thing{watch.length === 1 ? '' : 's'} to keep an eye on
          </summary>
          <ul className="mt-2 pl-5 list-disc space-y-1">
            {watch.map((issue) => (
              <li key={`${issue.code}-${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function DrilldownPanel({ data, error, onClose }: {
  data: ManagementDrilldownResponse | null;
  error: string | null;
  onClose: () => void;
}) {
  return (
    <section className="rounded-lg bg-bg-surface border border-accent/50 p-4 print:hidden">
      <div className="flex justify-between gap-3 items-center mb-3">
        <div>
          <h2 className="font-semibold">What is behind this number</h2>
          {data?.legacyUnavailable && <p className="text-xs text-warning">Anything from before the books started isn't listed here.</p>}
        </div>
        <Button size="sm" onClick={onClose}>Close</Button>
      </div>
      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {data && (
        <div className="overflow-x-auto max-h-96">
          <Table className="text-xs">
            <TableHeader><TableRow className="text-left text-text-tertiary">
              <TableHead>Date</TableHead><TableHead>What happened</TableHead><TableHead>Part of</TableHead><TableHead className="text-right">Amount</TableHead>
            </TableRow></TableHeader>
            <TableBody>{data.rows.map((row) => (
              <TableRow key={`${row.journalEntryId}-${row.accountCode}`}>
                <TableCell className="py-2 whitespace-nowrap">{day(row.businessDate)}</TableCell>
                <TableCell>{row.description}</TableCell><TableCell>{moneyWord(row.accountCode, row.accountName)}</TableCell>
                <TableCell className="text-right font-mono">{row.amountPesewas < 0 ? '− ' : ''}{formatMoneyWithCurrency(Math.abs(row.amountPesewas))}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
          {data.rows.length === 0 && <p className="text-sm text-text-tertiary py-3">Nothing recorded for this yet.</p>}
          {data.truncated && <p className="text-xs text-warning mt-2">Showing the latest 500.</p>}
        </div>
      )}
    </section>
  );
}

/** When the shop says it doesn't bank, an empty bank account is only noise. */
function withoutIdleBank<T extends { kind: string; balancePesewas: number }>(
  accounts: T[], bankInUse: boolean,
): T[] {
  return bankInUse
    ? accounts
    : accounts.filter((account) => account.kind !== 'BANK' || account.balancePesewas !== 0);
}

type OpenDrilldown = (req: Omit<ManagementDrilldownRequest, 'reportAccessToken'>) => Promise<void>;

function ProfitView({ data, onDrilldown }: { data: ManagementIncomeStatementResponse; onDrilldown: OpenDrilldown }) {
  return (
    <>
      <ProfitCard data={data} source={(accountCode) => () => void onDrilldown({
        accountCode, fromDate: data.fromDate, toDate: data.toDate,
      })} />
      <TradingMoneyCard data={data} />
    </>
  );
}

function PositionView({ data, onStartBooks, onDrilldown }: {
  data: ManagementPositionResponse; onStartBooks?: () => void; onDrilldown: OpenDrilldown;
}) {
  return (
    <>
      <WaitingVoidsNote data={data.waitingVoids} />
      <WorthCard data={data} source={(accountCode) => () => void onDrilldown({ accountCode, asOfDate: data.asOfDate })} />
      <SpendCard data={data.keptAndFree} onStartBooks={onStartBooks} />
      {data.keptAndFree && <KeptCard data={data.keptAndFree} />}
    </>
  );
}

function CashView({ data, onDrilldown }: { data: ManagementCashflowResponse; onDrilldown: OpenDrilldown }) {
  const bankInUse = useBankInUse();
  return (
    <MoneyMovedCard data={data}>
      <Sum title="Where the money is now" lines={withoutIdleBank(data.accounts, bankInUse)
        .filter((account) => !account.inTransit || account.balancePesewas !== 0).map((account) => ({
        label: account.name, amountPesewas: account.balancePesewas, always: true,
        help: account.inTransit ? 'Waiting for the deposit to be confirmed' : account.lastReconciledAt
          ? `Last counted ${day(account.lastReconciledAt.slice(0, 10))}`
          : account.balancePesewas !== 0 ? 'Not counted yet' : undefined,
        onSource: () => void onDrilldown({ financialAccountId: account.id, fromDate: data.fromDate, toDate: data.toDate }),
      }))} />
    </MoneyMovedCard>
  );
}

function ObligationsView({ data, compact, pin, accounts, onPaid, onPinConsumed, onDrilldown }: {
  data: ManagementObligationsResponse;
  compact: boolean;
  pin: string;
  accounts: ManagementAccountsListResponse['accounts'];
  onPaid: () => Promise<void>;
  onPinConsumed: () => void;
  onDrilldown: (req: Omit<ManagementDrilldownRequest, 'reportAccessToken'>) => Promise<void>;
}) {
  const [obligationId, setObligationId] = useState(data.rows[0]?.id ?? '');
  const selectedObligation = data.rows.find((row) => row.id === obligationId);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState(selectedObligation?.dueDate ?? '');
  const [disputed, setDisputed] = useState(selectedObligation?.disputed ?? false);
  const [obligationNotes, setObligationNotes] = useState('');

  async function pay() {
    const result = await counter.managementPayObligation({
      obligationId, financialAccountId: accountId,
      amountPesewas: Math.round(Number(amount) * 100), pin,
    }).finally(onPinConsumed);
    if (!result.success) return setMessage(result.error);
    setMessage(`Payment saved. ${formatMoneyWithCurrency(result.data.outstandingPesewas)} is still owed.`);
    setAmount('');
    await onPaid();
  }
  async function maintain() {
    const result = await counter.managementUpdateObligation({
      obligationId, dueDate, disputed, notes: obligationNotes || null, pin,
    }).finally(onPinConsumed);
    setMessage(result.success ? 'Saved.' : result.error);
    if (result.success) await onPaid();
  }
  return (
    <MoneyCard title="Who do I have to pay?" answer={billsAnswer(data)}>
      <BillsSum data={data} />
      {!compact && (
        <>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow className="text-left text-text-tertiary">
              <TableHead>Pay by</TableHead><TableHead>Who</TableHead><TableHead>What for</TableHead><TableHead>State</TableHead><TableHead className="text-right">Still to pay</TableHead><TableHead></TableHead>
            </TableRow></TableHeader>
            <TableBody>{data.rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="py-2 whitespace-nowrap">{row.dueDate ? day(row.dueDate) : 'No date'}</TableCell>
                <TableCell>{row.creditorName}</TableCell><TableCell>{billWord(row.obligationType)}</TableCell><TableCell>{row.bucket === 'OVERDUE' ? 'Late' : codeLabel(row.status)}</TableCell>
                <TableCell className="text-right font-mono">{formatMoneyWithCurrency(row.outstandingPesewas)}</TableCell>
                <TableCell className="text-right"><Button variant="link" className="text-inherit text-xs" onClick={() => void onDrilldown({
                  sourceType: row.sourceType, sourceId: row.sourceId, asOfDate: data.asOfDate,
                })}>See entries</Button></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </div>
        {data.rows.length > 0 && accounts.length > 0 && (
          <div className="rounded-lg border border-border p-3">
            <div className="text-base font-semibold text-text-primary mb-2">Pay a bill</div>
            {message && <div className="text-sm mb-2">{message}</div>}
            <div className="grid @xl:grid-cols-3 gap-2">
              <NativeSelect className="px-2" value={obligationId} onChange={(e) => {
                const row = data.rows.find((item) => item.id === e.target.value);
                setObligationId(e.target.value); setDueDate(row?.dueDate ?? '');
                setDisputed(row?.disputed ?? false); setObligationNotes('');
              }}>
                {data.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.creditorName} — {formatMoneyWithCurrency(row.outstandingPesewas)}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect className="px-2" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </NativeSelect>
              <Input className="px-2" value={amount} onChange={(e) => setAmount(e.target.value)}
                placeholder="Amount (GHS)" inputMode="decimal" />
            </div>
            <Button className="mt-2" onClick={() => void pay()} disabled={!(Number(amount) > 0)}>
              Save payment
            </Button>
            <div className="grid @xl:grid-cols-3 gap-2 mt-3 pt-3 border-t border-border-subtle">
              <Input className="px-2" type="date" aria-label="Pay by" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={disputed} onChange={(e) => setDisputed(e.target.checked)} /> We don't agree with this bill
              </label>
              <Input className="px-2" value={obligationNotes} onChange={(e) => setObligationNotes(e.target.value)}
                placeholder="Note" />
            </div>
            <Button className="mt-2" onClick={() => void maintain()} disabled={!dueDate}>Save date</Button>
          </div>
        )}
        </>
      )}
    </MoneyCard>
  );
}

const RELIES_ON: Record<string, { name: string; of: string }> = {
  CUSTOMER: { name: 'Biggest customer', of: 'your sales' },
  PRODUCT: { name: 'Best product', of: 'what you make on goods' },
  SUPPLIER: { name: 'Biggest supplier', of: 'the stock you buy' },
  CATEGORY: { name: 'Best category', of: 'what you make on goods' },
  PAYMENT_RAIL: { name: 'Main way customers pay', of: 'your sales' },
};

function ConcentrationView({ data, compact, pin, onRefresh, onPinConsumed }: {
  data: ManagementConcentrationResponse;
  compact: boolean;
  pin: string;
  onRefresh: () => Promise<void>;
  onPinConsumed: () => void;
}) {
  const danger = data.dimensions.filter((item) => item.risk === 'DANGER');
  const [message, setMessage] = useState<string | null>(null);
  async function saveThreshold(
    dimension: ManagementConcentrationResponse['dimensions'][number],
    warningPct: number,
    dangerPct: number,
  ) {
    const result = await counter.managementUpdateThreshold({
      dimension: dimension.dimension as 'CUSTOMER' | 'PRODUCT' | 'SUPPLIER' | 'CATEGORY' | 'PAYMENT_RAIL',
      warningBps: Math.round(warningPct * 100),
      dangerBps: Math.round(dangerPct * 100),
      pin,
    }).finally(onPinConsumed);
    setMessage(result.success ? 'Saved.' : result.error);
    if (result.success) await onRefresh();
  }
  return (
    <MoneyCard title="Does the shop depend too much on one thing?"
      answer={danger.length > 0
        ? `Yes: ${danger.map((item) => (RELIES_ON[item.dimension]?.name ?? codeLabel(item.dimension)).toLowerCase()).join(', ')}. If that stopped, the shop would feel it.`
        : 'No. Nothing is big enough to worry about in these dates.'}>
      <div className="grid @2xl:grid-cols-2 @6xl:grid-cols-5 gap-3">
        {data.dimensions.map((item) => (
          <div key={item.dimension} className="rounded-lg bg-bg-deep border border-border p-3">
            <div className="text-sm text-text-secondary">{RELIES_ON[item.dimension]?.name ?? codeLabel(item.dimension)}</div>
            <div className="font-mono text-xl mt-1">{(item.topOneBps / 100).toFixed(1)}%</div>
            <div className={`text-xs mt-1 ${item.risk === 'DANGER' ? 'text-danger' : item.risk === 'WARNING' ? 'text-warning' : 'text-success'}`}>
              {item.risk === 'DANGER' ? 'Too much' : item.risk === 'WARNING' ? 'Keep an eye on it' : 'Fine'}
            </div>
            {item.exposures[0] && (
              <div className="text-xs text-text-secondary mt-2">
                {item.dimension === 'PAYMENT_RAIL' ? paymentLabel(item.exposures[0].id) : item.dimension === 'CATEGORY' ? codeLabel(item.exposures[0].name) : item.exposures[0].name}: this share of {RELIES_ON[item.dimension]?.of}
                {item.dimension === 'PAYMENT_RAIL' && item.exposures[0].id === 'CASH' && '. Taking mostly cash is normal.'}
              </div>
            )}
            {!compact && (
              <ThresholdInputs
                warningBps={item.warningBps}
                dangerBps={item.dangerBps}
                onSave={(warning, danger) => void saveThreshold(item, warning, danger)}
              />
            )}
          </div>
        ))}
      </div>
      {message && <div className="text-sm text-text-secondary">{message}</div>}
    </MoneyCard>
  );
}

function ThresholdInputs({ warningBps, dangerBps, onSave }: {
  warningBps: number;
  dangerBps: number;
  onSave: (warningPct: number, dangerPct: number) => void;
}) {
  const [warning, setWarning] = useState(String(warningBps / 100));
  const [danger, setDanger] = useState(String(dangerBps / 100));
  return (
    <div className="mt-3 grid grid-cols-2 gap-1">
      <span className="col-span-2 text-xs text-text-secondary">Warn me at, and too much at (%)</span>
      <Input className="text-xs h-8 px-1" value={warning} onChange={(e) => setWarning(e.target.value)}
        aria-label="Warn me at, percent" />
      <Input className="text-xs h-8 px-1" value={danger} onChange={(e) => setDanger(e.target.value)}
        aria-label="Too much at, percent" />
      <Button size="sm" className="col-span-2" onClick={() => onSave(Number(warning), Number(danger))}>Save</Button>
    </div>
  );
}

function DownsideView({ data, compact, pin, riskConfig, onRefresh, onPinConsumed, onUseScenario }: {
  data: ManagementDownsideResponse;
  compact: boolean;
  pin: string;
  riskConfig: ManagementRiskConfigResponse | null;
  onRefresh: () => Promise<void>;
  onPinConsumed: () => void;
  onUseScenario: (scenario: ManagementSavedScenario) => void;
}) {
  const [scenarioName, setScenarioName] = useState('');
  const [assumptionDriver, setAssumptionDriver] = useState('salesVolumeChangeBps');
  const [assumptionBaseline, setAssumptionBaseline] = useState('0');
  const [assumptionDownside, setAssumptionDownside] = useState('-10');
  const [assumptionRationale, setAssumptionRationale] = useState('');
  const [assumptionReviewDate, setAssumptionReviewDate] = useState(today);
  const [message, setMessage] = useState<string | null>(null);

  async function saveCurrentScenario() {
    const result = await counter.managementSaveScenario({
      name: scenarioName,
      horizonDays: data.horizonDays,
      drivers: data.drivers,
      pin,
    }).finally(onPinConsumed);
    setMessage(result.success ? `${result.data.name} saved.` : result.error);
    if (result.success) { setScenarioName(''); await onRefresh(); }
  }

  async function saveAssumption() {
    const result = await counter.managementSaveRiskAssumption({
      driver: assumptionDriver,
      baselineBps: Math.round(Number(assumptionBaseline) * 100),
      downsideBps: Math.round(Number(assumptionDownside) * 100),
      rationale: assumptionRationale || null,
      reviewDate: assumptionReviewDate || null,
      pin,
    }).finally(onPinConsumed);
    setMessage(result.success ? 'Saved.' : result.error);
    if (result.success) { setAssumptionRationale(''); await onRefresh(); }
  }
  // A cash forecast with no cash to start from is made up, not cautious.
  if (!data.dataQuality.cutoverDate) {
    return (
      <MoneyCard title="What if things change?"
        answer="Shown once the shop's books have started. To look ahead, Counter needs to know how much money there is now." />
    );
  }
  const p = data.projected;
  return (
    <MoneyCard title="What if things change?"
      answer={`In ${data.horizonDays} days you would have ${formatMoneyWithCurrency(p.endingCashPesewas)}.${p.firstNegativeCashDate ? ` The money would run out on ${day(p.firstNegativeCashDate)}.` : ' The money would not run out.'}`}>
      <CardGrid items={[
        ['You would sell', p.revenuePesewas],
        ['Left after the cost of goods', p.grossProfitPesewas],
        ['Profit after running costs', p.operatingProfitPesewas],
        ['Lowest your money would get', p.minimumCashPesewas],
        ...(p.breakEvenRevenuePesewas != null
          ? [['You must sell this much to make no loss', p.breakEvenRevenuePesewas] as [string, number]] : []),
      ]} />
      {!compact && (
        <>
          <p className="text-xs text-text-tertiary">This is a guess from your recent sales and the changes you picked, not a promise.</p>
          {message && <FeedbackBanner>{message}</FeedbackBanner>}
          <div className="grid @4xl:grid-cols-2 gap-3 print:hidden">
            <ControlBox title="Your saved what-ifs">
              <div className="space-y-2 mb-3">
                {(riskConfig?.scenarios ?? []).map((scenario) => (
                  <div key={scenario.id} className="flex justify-between items-center gap-2 text-sm">
                    <span>{scenario.name} · {scenario.horizonDays} days</span>
                    <Button variant="link" className="text-inherit text-xs" onClick={() => onUseScenario(scenario)}>Use</Button>
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Input className="flex-1 px-2" value={scenarioName} onChange={(e) => setScenarioName(e.target.value)}
                  placeholder="Name it" />
                <Button onClick={() => void saveCurrentScenario()} disabled={!scenarioName.trim()}>Save this one</Button>
              </div>
            </ControlBox>
            <ControlBox title="Things you are watching">
              <div className="space-y-2 mb-3">
                {(riskConfig?.assumptions ?? []).map((assumption) => (
                  <div key={assumption.id} className="text-sm border-b border-border-subtle pb-2">
                    <span className="font-medium">{driverWord(assumption.driver)}</span>
                    <span className="text-text-tertiary"> · {(assumption.baselineBps / 100).toFixed(1)}% → {(assumption.downsideBps / 100).toFixed(1)}% · look again {assumption.reviewDate ? day(assumption.reviewDate) : 'any time'}</span>
                    {assumption.rationale && <div className="text-xs text-text-secondary">{assumption.rationale}</div>}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NativeSelect className="col-span-2 px-2" value={assumptionDriver} onChange={(e) => setAssumptionDriver(e.target.value)}>
                  {Object.keys(data.drivers).map((driver) => <option key={driver} value={driver}>{driverWord(driver)}</option>)}
                </NativeSelect>
                <Input className="px-2" value={assumptionBaseline} onChange={(e) => setAssumptionBaseline(e.target.value)}
                  placeholder="Now %" />
                <Input className="px-2" value={assumptionDownside} onChange={(e) => setAssumptionDownside(e.target.value)}
                  placeholder="Could become %" />
                <Input className="col-span-2 px-2" value={assumptionRationale} onChange={(e) => setAssumptionRationale(e.target.value)}
                  placeholder="Why?" />
                <Input className="px-2" type="date" value={assumptionReviewDate} onChange={(e) => setAssumptionReviewDate(e.target.value)} />
                <Button onClick={() => void saveAssumption()}>Save</Button>
              </div>
            </ControlBox>
          </div>
        </>
      )}
    </MoneyCard>
  );
}

function CardGrid({ items, className = 'grid-cols-2 @4xl:grid-cols-3' }: {
  items: Array<[string, number]>; className?: string;
}) {
  return (
    <div className={`grid ${className} gap-3`}>
      {items.map(([label, amount]) => (
        <div key={label} className="rounded-lg bg-bg-deep border border-border p-3">
          <div className="text-sm text-text-secondary">{label}</div>
          <div className={`font-mono tnum text-lg mt-1 ${amount < 0 ? 'text-danger' : ''}`}>
            {formatMoneyWithCurrency(amount)}
          </div>
        </div>
      ))}
    </div>
  );
}

function exportPackCsv(data: Partial<LoadedPack>, fromDate: string, toDate: string) {
  const rows: Array<{ section: string; label: string; amountPesewas: number; note: string }> = [];
  if (data.profit) {
    const a = data.profit.accrual;
    rows.push(
      { section: 'Profit', label: 'Net sales', amountPesewas: a.netSalesPesewas, note: '' },
      { section: 'Profit', label: 'COGS', amountPesewas: a.cogsPesewas, note: '' },
      { section: 'Profit', label: 'Gross profit', amountPesewas: a.grossProfitPesewas, note: '' },
      { section: 'Profit', label: 'Operating profit', amountPesewas: a.operatingProfitPesewas, note: '' },
      { section: 'Profit', label: 'Net management profit', amountPesewas: a.netManagementProfitPesewas, note: '' },
      { section: 'Profit', label: 'Cash operating surplus', amountPesewas: data.profit.cash.cashOperatingSurplusPesewas, note: '' },
    );
  }
  const kept = data.position?.keptAndFree;
  if (kept) {
    rows.push(
      { section: 'Kept and free', label: 'Profit since cutover', amountPesewas: kept.profitSinceCutoverPesewas, note: `Cutover ${kept.cutoverDate}` },
      { section: 'Kept and free', label: 'Taken out by the owner', amountPesewas: kept.ownerDrawingsPesewas, note: '' },
      { section: 'Kept and free', label: 'Profit kept', amountPesewas: kept.profitKeptPesewas, note: '' },
      { section: 'Kept and free', label: 'Money on hand', amountPesewas: kept.cashOnHandPesewas, note: '' },
      { section: 'Kept and free', label: 'Not counted recently', amountPesewas: kept.notCountedRecentlyPesewas, note: 'Included in money on hand' },
      { section: 'Kept and free', label: 'Overdue bills', amountPesewas: kept.overdueBillsPesewas, note: '' },
      { section: 'Kept and free', label: 'Bills with no due date', amountPesewas: kept.undatedBillsPesewas, note: '' },
      { section: 'Kept and free', label: 'Tax collected, not yet paid', amountPesewas: kept.taxOwedPesewas, note: '' },
      { section: 'Kept and free', label: 'Bills due in the next 7 days', amountPesewas: kept.dueNext7DaysPesewas, note: '' },
      { section: 'Kept and free', label: 'Bills due in the next 30 days', amountPesewas: kept.dueNext30DaysPesewas, note: '' },
      { section: 'Kept and free', label: 'Free after 7 days of bills', amountPesewas: kept.freeCashAfter7DaysPesewas, note: '' },
      { section: 'Kept and free', label: 'Free after 30 days of bills', amountPesewas: kept.freeCashAfter30DaysPesewas, note: '' },
    );
  }
  if (data.position) {
    for (const line of data.position.assets.lines) rows.push({ section: 'Assets', label: line.label, amountPesewas: line.amountPesewas, note: line.note ?? '' });
    for (const line of data.position.liabilities.lines) rows.push({ section: 'Liabilities', label: line.label, amountPesewas: line.amountPesewas, note: line.note ?? '' });
    for (const line of data.position.equity.lines) rows.push({ section: 'Equity', label: line.label, amountPesewas: line.amountPesewas, note: line.note ?? '' });
  }
  if (data.cash) {
    for (const account of data.cash.accounts) {
      rows.push({
        section: 'Cash accounts', label: account.name,
        amountPesewas: account.balancePesewas,
        note: account.lastReconciledAt ? `Reconciled ${account.lastReconciledAt}` : 'Unreconciled',
      });
    }
  }
  if (data.obligations) {
    for (const obligation of data.obligations.rows) {
      rows.push({
        section: 'Obligations', label: obligation.creditorName,
        amountPesewas: obligation.outstandingPesewas,
        note: `${obligation.obligationType}; due ${obligation.dueDate ?? 'MISSING'}`,
      });
    }
  }
  if (data.concentration) {
    for (const item of data.concentration.dimensions) {
      rows.push({
        section: 'Concentration', label: `${item.dimension} top-one share`,
        amountPesewas: item.totalPesewas,
        note: `${(item.topOneBps / 100).toFixed(2)}%; HHI ${item.hhi}; ${item.risk}`,
      });
    }
  }
  if (data.downside) {
    rows.push(
      { section: 'Downside', label: 'Projected revenue', amountPesewas: data.downside.projected.revenuePesewas, note: data.downside.preset },
      { section: 'Downside', label: 'Projected operating profit', amountPesewas: data.downside.projected.operatingProfitPesewas, note: data.downside.preset },
      { section: 'Downside', label: 'Projected ending cash', amountPesewas: data.downside.projected.endingCashPesewas, note: data.downside.preset },
    );
  }
  exportRowsAsCsv(
    buildCsvFilename('owner_management_pack', [fromDate, toDate]),
    rows,
    [
      { header: 'section', get: (row) => row.section },
      { header: 'label', get: (row) => row.label },
      { header: 'amount_ghs', get: (row) => pesewasToCsvNumber(row.amountPesewas) },
      { header: 'note', get: (row) => row.note },
    ],
  );
}
