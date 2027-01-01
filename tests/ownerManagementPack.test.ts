import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSaleCore } from '../src/main/services/sales';
import { VAT_ENABLED, inputTaxForCost, vatForSale } from '../src/shared/lib/vat';
import { setPaymentSettings } from '../src/main/services/paymentSettings';
import { createSaleVoidRequest, reviewSaleVoidRequest } from '../src/main/services/voids';
import {
  activateFinancialCutover,
  createAccountTransfer,
  createBusinessExpense,
  createFinancialAccount,
  createLiabilityAgreement,
  depreciateFixedAsset,
  disposeFixedAsset,
  getFinancialDataQuality,
  listFixedAssets,
  listRiskConfiguration,
  payObligation,
  postJournal,
  recordInventoryValuationMovement,
  registerFixedAsset,
  reverseJournal,
  saveScenario,
  setLedgerShadowMode,
  updateFinancialAccount,
  updateObligation,
  upsertRiskAssumption,
  verifyLedgerShadow,
} from '../src/main/services/ledger';
import {
  getConcentrationReport,
  getDebtMaturity,
  getIncomeStatement,
  getManagementBalanceSheet,
  getManagementCashflow,
  getManagementDrilldown,
  runDownsideScenario,
} from '../src/main/services/managementReports';

const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations',
);
const OWNER = 'dev-supervisor-1';
const CASHIER = 'dev-counter-1';
const LOCATION = 'loc-main-counter';
const DEVICE = 'owner-pack-test-device';
const PIN = '9999';

let db: ReturnType<typeof Database>;
let productId: string;
let productCost: number;
let cutoverDate: string;

function addDays(date: string, days: number): string {
  const out = new Date(`${date}T00:00:00.000Z`);
  out.setUTCDate(out.getUTCDate() + days);
  return out.toISOString().slice(0, 10);
}

function ledgerAccountId(code: string): string {
  return (db.prepare(
    'SELECT id FROM ledger_accounts WHERE location_id = ? AND code = ?',
  ).get(LOCATION, code) as { id: string }).id;
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  db.prepare("UPDATE workers SET role = 'OWNER' WHERE id = ?").run(OWNER);
  const product = db.prepare(
    "SELECT id, cost_price_pesewas AS cost FROM products WHERE sku = 'STAR-330'",
  ).get() as { id: string; cost: number };
  productId = product.id;
  productCost = product.cost;
  cutoverDate = new Date().toISOString().slice(0, 10);
  const prior = addDays(cutoverDate, -1);
  db.prepare(
    `INSERT INTO stock_movements (
       id, product_id, location_id, quantity, reason_code, worker_id,
       unit_cost_pesewas, total_value_pesewas,
       created_at, created_by, updated_by, device_id
     ) VALUES ('sm-opening', ?, ?, 10, 'OPENING_STOCK', ?, ?, ?,
               ?, ?, ?, ?)`,
  ).run(
    productId, LOCATION, OWNER, productCost, 10 * productCost,
    `${prior}T12:00:00.000Z`, OWNER, OWNER, DEVICE,
  );
  db.prepare(
    `INSERT INTO stocktake_events (
       id, location_id, status, started_by, started_at, completed_at,
       supervisor_approval_id, total_expected_stock_value_pesewas,
       products_counted, created_by, updated_by, device_id
     ) VALUES ('st-opening', ?, 'COMPLETED', ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run(
    LOCATION, CASHIER, `${prior}T10:00:00.000Z`, `${prior}T11:00:00.000Z`,
    OWNER, 10 * productCost, CASHIER, CASHIER, DEVICE,
  );
  db.prepare(
    `INSERT INTO period_closes (
       id, location_id, business_date, sealed_by, device_id
     ) VALUES ('pc-opening', ?, ?, ?, ?)`,
  ).run(LOCATION, prior, OWNER, DEVICE);
});

afterEach(() => db?.close());

function activate(openingCash = 10_000) {
  return activateFinancialCutover(db, {
    locationId: LOCATION,
    cutoverDate,
    balances: [
      { ledgerAccountId: ledgerAccountId('CASH_TILL_DEFAULT'), amountPesewas: openingCash },
      { ledgerAccountId: ledgerAccountId('INVENTORY'), amountPesewas: 10 * productCost },
    ],
    actorWorkerId: OWNER,
    pin: PIN,
    deviceId: DEVICE,
  });
}

describe('owner management ledger foundation', () => {
  it('dual-posts and verifies operational activity in shadow mode before cutover', () => {
    const started = setLedgerShadowMode(db, {
      locationId: LOCATION, enabled: true,
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    expect(started).toMatchObject({ enabled: true, status: 'PASS', salesChecked: 0 });
    const till = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    const shiftId = openShift(db, {
      workerId: CASHIER, locationId: LOCATION, shiftType: 'COUNTER',
      openingCashPesewas: 0, financialAccountId: till, deviceId: DEVICE,
    }).shiftId;
    completeSaleCore(db, {
      shiftId, workerId: CASHIER, workerName: 'Dev Counter', locationId: LOCATION,
      channel: 'WALK_IN', lines: [{ productId, quantity: 1, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 800, deviceId: DEVICE, shopName: 'Shadow Shop',
    });
    const verification = verifyLedgerShadow(db, LOCATION);
    expect(verification.issues).toEqual([]);
    expect(verification).toMatchObject({
      enabled: true, status: 'PASS', salesChecked: 1, stockMovementsChecked: 1,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM financial_cutovers").get())
      .toEqual({ count: 0 });
  });

  it('creates one balanced immutable opening journal and seeds exact inventory valuation', () => {
    const result = activate();
    const totals = db.prepare(
      `SELECT SUM(debit_pesewas) AS debit, SUM(credit_pesewas) AS credit
         FROM journal_lines WHERE journal_entry_id = ?`,
    ).get(result.openingJournalEntryId) as { debit: number; credit: number };
    expect(totals.debit).toBe(totals.credit);

    const valuation = db.prepare(
      `SELECT balance_quantity AS quantity, balance_value_pesewas AS value
         FROM inventory_valuation_movements WHERE product_id = ?`,
    ).get(productId) as { quantity: number; value: number };
    expect(valuation).toEqual({ quantity: 10, value: 10 * productCost });

    expect(() => db.prepare(
      "UPDATE journal_entries SET description = 'tampered' WHERE id = ?",
    ).run(result.openingJournalEntryId)).toThrow(/immutable/);
  });

  it('posts idempotently and refuses unbalanced journals', () => {
    activate();
    const valid = {
      locationId: LOCATION,
      businessDate: cutoverDate,
      occurredAt: `${cutoverDate}T12:00:00.000Z`,
      sourceType: 'TEST',
      sourceId: 'one',
      postingType: 'CAPITAL',
      description: 'Test capital',
      actorWorkerId: OWNER,
      deviceId: DEVICE,
      lines: [
        { accountCode: 'CASH_BANK_DEFAULT', debitPesewas: 500 },
        { accountCode: 'OWNER_CAPITAL', creditPesewas: 500 },
      ],
    };
    expect(postJournal(db, valid).created).toBe(true);
    expect(postJournal(db, valid).created).toBe(false);
    expect(() => postJournal(db, {
      ...valid,
      sourceId: 'bad',
      lines: [
        { accountCode: 'CASH_BANK_DEFAULT', debitPesewas: 500 },
        { accountCode: 'OWNER_CAPITAL', creditPesewas: 499 },
      ],
    })).toThrow(/unbalanced/);
  });

  it('reverses by appending an exact opposite journal without editing history', () => {
    activate();
    const original = postJournal(db, {
      locationId: LOCATION,
      businessDate: cutoverDate,
      occurredAt: `${cutoverDate}T10:00:00.000Z`,
      sourceType: 'TEST_EXPENSE',
      sourceId: 'expense-one',
      postingType: 'EXPENSE',
      description: 'Reversible expense',
      actorWorkerId: OWNER,
      deviceId: DEVICE,
      lines: [
        { accountCode: 'EXP_OTHER', debitPesewas: 700 },
        { accountCode: 'CASH_TILL_DEFAULT', creditPesewas: 700 },
      ],
    });
    const before = db.prepare(
      `SELECT description, status FROM journal_entries WHERE id = ?`,
    ).get(original.journalEntryId);
    const reversed = reverseJournal(db, {
      journalEntryId: original.journalEntryId,
      sourceType: 'TEST_REVERSAL',
      sourceId: 'expense-one-reversal',
      reason: 'Duplicate receipt',
      actorWorkerId: OWNER,
      pin: PIN,
      deviceId: DEVICE,
    });
    expect(db.prepare(
      'SELECT description, status FROM journal_entries WHERE id = ?',
    ).get(original.journalEntryId)).toEqual(before);
    const net = db.prepare(
      `SELECT SUM(jl.debit_pesewas - jl.credit_pesewas) AS net
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN ledger_accounts la ON la.id = jl.ledger_account_id
        WHERE la.code = 'EXP_OTHER'
          AND je.id IN (?, ?)`,
    ).get(original.journalEntryId, reversed.reversalJournalEntryId) as { net: number };
    expect(net.net).toBe(0);
  });

  it('uses moving weighted-average value, snapshots exact COGS, and keeps statements balanced', () => {
    activate();
    const receiptId = 'sm-weighted-receipt';
    db.prepare(
      `INSERT INTO stock_movements (
         id, product_id, location_id, quantity, reason_code, worker_id,
         unit_cost_pesewas, total_value_pesewas,
         created_by, updated_by, device_id
       ) VALUES (?, ?, ?, 10, 'RECEIVED_FROM_SUPPLIER', ?, 200, 2000, ?, ?, ?)`,
    ).run(receiptId, productId, LOCATION, OWNER, OWNER, OWNER, DEVICE);
    const value = recordInventoryValuationMovement(db, {
      stockMovementId: receiptId,
      exactInboundValuePesewas: 2000,
      actorWorkerId: OWNER,
      deviceId: DEVICE,
    });
    postJournal(db, {
      locationId: LOCATION,
      businessDate: cutoverDate,
      occurredAt: `${cutoverDate}T12:00:00.000Z`,
      sourceType: 'TEST_RECEIPT',
      sourceId: receiptId,
      postingType: 'INVENTORY_RECEIPT',
      description: 'Weighted-average test receipt',
      actorWorkerId: OWNER,
      deviceId: DEVICE,
      lines: [
        { accountCode: 'INVENTORY', debitPesewas: 2000 },
        { accountCode: 'AP_TRADE', creditPesewas: 2000 },
      ],
    });
    expect(value.averageUnitCostPesewas).toBe(Math.round((10 * productCost + 2000) / 20));

    const shiftId = openShift(db, {
      workerId: CASHIER,
      locationId: LOCATION,
      shiftType: 'COUNTER',
      openingCashPesewas: 0,
      deviceId: DEVICE,
    }).shiftId;
    const sale = completeSaleCore(db, {
      shiftId,
      workerId: CASHIER,
      workerName: 'Dev Counter',
      locationId: LOCATION,
      channel: 'WALK_IN',
      lines: [{ productId, quantity: 3, unitPricePesewas: 800 }],
      paymentMethod: 'CASH',
      cashGivenPesewas: 2400,
      deviceId: DEVICE,
      shopName: 'Counter Test',
    });
    const line = db.prepare(
      'SELECT line_cogs_pesewas AS cogs FROM sale_lines WHERE sale_id = ?',
    ).get(sale.saleId) as { cogs: number };
    expect(line.cogs).toBe(value.averageUnitCostPesewas * 3);

    const position = getManagementBalanceSheet(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION, asOfDate: cutoverDate,
    });
    expect(position.integrityOk).toBe(true);
    expect(position.equationDifferencePesewas).toBe(0);

    const profit = getIncomeStatement(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION, fromDate: cutoverDate, toDate: cutoverDate,
    });
    // The VAT build reclaims the input VAT inside the cost; COGS is the rest.
    const expectedCogs = inputTaxForCost(line.cogs).taxablePesewas;
    expect(profit.accrual.cogsPesewas).toBe(expectedCogs);
    expect(profit.accrual.grossProfitPesewas)
      .toBe(profit.accrual.netSalesPesewas - expectedCogs);
  });

  it('excludes internal transfers from net cash and preserves the cash identity', () => {
    activate();
    const till = (db.prepare(
      "SELECT id FROM financial_accounts WHERE ledger_account_id = ?",
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    const bank = (db.prepare(
      "SELECT id FROM financial_accounts WHERE ledger_account_id = ?",
    ).get(ledgerAccountId('CASH_BANK_DEFAULT')) as { id: string }).id;
    createAccountTransfer(db, {
      fromFinancialAccountId: till,
      toFinancialAccountId: bank,
      amountPesewas: 2000,
      occurredAt: `${addDays(cutoverDate, 1)}T12:00:00.000Z`,
      actorWorkerId: OWNER,
      pin: PIN,
      deviceId: DEVICE,
    });
    const cash = getManagementCashflow(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION,
      fromDate: addDays(cutoverDate, 1),
      toDate: addDays(cutoverDate, 1),
    });
    expect(cash.transferLines).toHaveLength(1);
    expect(cash.netExternalCashflowPesewas).toBe(0);
    expect(cash.openingCashPesewas + cash.netExternalCashflowPesewas)
      .toBe(cash.endingCashPesewas);
  });

  it('flags an account holding money that nobody has counted, and only that one', () => {
    activate();
    // The cutover stamps the till as reconciled. Clear it so the till looks
    // like what we care about: an account with cash in it that nobody has
    // counted. Every other seeded account is dormant and must stay quiet —
    // an account that has never held a cedi cannot be out of balance.
    db.prepare(
      'UPDATE financial_accounts SET last_reconciled_at = NULL WHERE ledger_account_id = ?',
    ).run(ledgerAccountId('CASH_TILL_DEFAULT'));

    const quality = getFinancialDataQuality(db, {
      locationId: LOCATION,
      asOfDate: cutoverDate,
      reportKind: 'POSITION',
    });
    expect(quality.status).toBe('PROVISIONAL');
    const stale = quality.issues.filter((issue) => issue.code === 'STALE_ACCOUNT_RECONCILIATION');
    expect(stale).toHaveLength(1);
    expect(stale[0]!.amountPesewas).toBe(10_000);
  });

  // A warning nobody can ever clear is a warning nobody reads. These three
  // keep the list to things the shop can actually act on.
  it('does not report today still being open as something to put right', () => {
    activate();
    const today = new Date().toISOString().slice(0, 10);
    const quality = getFinancialDataQuality(db, {
      locationId: LOCATION, toDate: today, reportKind: 'PROFIT',
    });
    expect(quality.issues.some((issue) => issue.code === 'PERIOD_NOT_SEALED')).toBe(false);
    // Still not COMPLETE — the day is unfinished — just not an open item.
    expect(quality.status).not.toBe('COMPLETE');
  });

  it('does report a day that finished and was never sealed', () => {
    activate();
    // The cutover seals the day before it, so reach further back for a day
    // that simply finished without anyone sealing it.
    const unsealed = addDays(new Date().toISOString().slice(0, 10), -3);
    const quality = getFinancialDataQuality(db, {
      locationId: LOCATION, toDate: unsealed, reportKind: 'PROFIT',
    });
    expect(quality.issues.some((issue) => issue.code === 'PERIOD_NOT_SEALED')).toBe(true);
  });

  it('stays quiet about an account that has never held money', () => {
    activate();
    const staleCount = (q: ReturnType<typeof getFinancialDataQuality>) =>
      q.issues.filter((issue) => issue.code === 'STALE_ACCOUNT_RECONCILIATION').length;
    const before = staleCount(getFinancialDataQuality(db, {
      locationId: LOCATION, reportKind: 'POSITION',
    }));
    createFinancialAccount(db, {
      locationId: LOCATION, name: 'Never used wallet', kind: 'MOMO', provider: 'TEST',
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    const after = staleCount(getFinancialDataQuality(db, {
      locationId: LOCATION, reportKind: 'POSITION',
    }));
    expect(after).toBe(before);
  });

  it('maintains accounts and obligations without bypassing structured controls', () => {
    activate();
    const account = createFinancialAccount(db, {
      locationId: LOCATION, name: 'Dormant wallet', kind: 'MOMO', provider: 'TEST',
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    expect(updateFinancialAccount(db, {
      financialAccountId: account.id, name: 'Archived wallet', provider: 'TEST',
      active: false, actorWorkerId: OWNER, deviceId: DEVICE,
    }).active).toBe(false);
    expect(updateFinancialAccount(db, {
      financialAccountId: account.id, name: 'Restored wallet', provider: 'TEST',
      active: true, actorWorkerId: OWNER, deviceId: DEVICE,
    }).active).toBe(true);

    const expense = createBusinessExpense(db, {
      locationId: LOCATION, category: 'UTILITIES', payee: 'ECG', incurredDate: cutoverDate,
      dueDate: addDays(cutoverDate, 5), amountPesewas: 1000,
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    const obligation = db.prepare(
      "SELECT id FROM obligations WHERE source_type = 'BUSINESS_EXPENSE' AND source_id = ?",
    ).get(expense.businessExpenseId) as { id: string };
    updateObligation(db, {
      obligationId: obligation.id, dueDate: addDays(cutoverDate, 7), disputed: true,
      notes: 'Bill under review', actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    const maturity = getDebtMaturity(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION, asOfDate: cutoverDate,
    });
    expect(maturity.rows[0]).toMatchObject({
      id: obligation.id, disputed: true, dueDate: addDays(cutoverDate, 7), outstandingPesewas: 1000,
    });
    const till = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    expect(payObligation(db, {
      obligationId: obligation.id, financialAccountId: till, amountPesewas: 400,
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    }).outstandingPesewas).toBe(600);
  });

  it('posts straight-line depreciation and disposal through immutable journals', () => {
    activate();
    const till = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    const asset = registerFixedAsset(db, {
      locationId: LOCATION, name: 'Display fridge', assetClass: 'EQUIPMENT',
      acquiredDate: cutoverDate, costPesewas: 1200, residualValuePesewas: 0,
      usefulLifeMonths: 12, sourceFinancialAccountId: till,
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    const depreciation = depreciateFixedAsset(db, {
      fixedAssetId: asset.fixedAssetId, throughDate: cutoverDate,
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    expect(depreciation.depreciationPesewas).toBe(100);
    const depreciatedPosition = getManagementBalanceSheet(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION, asOfDate: cutoverDate,
    });
    expect(depreciatedPosition.assets.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'FIXED_ASSETS', amountPesewas: 1200 }),
      expect.objectContaining({ code: 'ACCUM_DEPRECIATION', amountPesewas: -100 }),
    ]));
    expect(depreciatedPosition.integrityOk).toBe(true);
    const disposal = disposeFixedAsset(db, {
      fixedAssetId: asset.fixedAssetId, disposedDate: cutoverDate,
      proceedsPesewas: 600, receivingFinancialAccountId: till,
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    expect(disposal.gainLossPesewas).toBe(-500);
    expect(listFixedAssets(db, LOCATION)[0]).toMatchObject({
      disposedAt: `${cutoverDate}T12:00:00.000Z`,
      accumulatedDepreciationPesewas: 100,
      disposalProceedsPesewas: 600,
    });
    const position = getManagementBalanceSheet(db, {
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
      locationId: LOCATION, asOfDate: cutoverDate,
    });
    expect(position.integrityOk).toBe(true);
  });

  it('persists reviewed assumptions and reusable downside scenarios', () => {
    activate();
    const assumption = upsertRiskAssumption(db, {
      locationId: LOCATION, driver: 'salesVolumeChangeBps', baselineBps: 0,
      downsideBps: -1500, rationale: 'Road works reduce foot traffic',
      reviewDate: addDays(cutoverDate, 30), actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    const drivers = {
      salesVolumeChangeBps: -1500, sellingPriceChangeBps: 0, cogsChangeBps: 500,
      fixedExpenseChangeBps: 0, variableExpenseChangeBps: 0, collectionChangeBps: -500,
      badDebtBps: 0, additionalInventoryLossBps: 100,
      removeTopCustomer: false, removeTopProduct: false,
    };
    const saved = saveScenario(db, {
      locationId: LOCATION, name: 'Road works', horizonDays: 90, drivers,
      actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE,
    });
    const config = listRiskConfiguration(db, LOCATION);
    expect(config.assumptions).toContainEqual(expect.objectContaining({ id: assumption.id, downsideBps: -1500 }));
    expect(config.scenarios).toContainEqual(expect.objectContaining({ id: saved.id, name: 'Road works', drivers }));
  });

  it('golden shop month answers all six owner questions and preserves every core identity', () => {
    activate();
    const till = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    const bank = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_BANK_DEFAULT')) as { id: string }).id;
    const shiftId = openShift(db, {
      workerId: CASHIER, locationId: LOCATION, shiftType: 'COUNTER',
      openingCashPesewas: 0, financialAccountId: till, deviceId: DEVICE,
    }).shiftId;
    completeSaleCore(db, {
      shiftId, workerId: CASHIER, workerName: 'Dev Counter', locationId: LOCATION,
      channel: 'WALK_IN', lines: [{ productId, quantity: 1, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 800, deviceId: DEVICE, shopName: 'Golden Shop',
    });
    createBusinessExpense(db, {
      locationId: LOCATION, category: 'UTILITIES', payee: 'ECG', incurredDate: cutoverDate,
      amountPesewas: 300, financialAccountId: till,
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    createLiabilityAgreement(db, {
      locationId: LOCATION, kind: 'BANK_LOAN', creditorName: 'Golden Bank',
      originalPrincipalPesewas: 1200, receivedFinancialAccountId: bank,
      startDate: cutoverDate,
      schedule: [{ dueDate: addDays(cutoverDate, 20), principalPesewas: 1200, interestPesewas: 0 }],
      actorWorkerId: OWNER, deviceId: DEVICE,
    });

    const access = { actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE, locationId: LOCATION };
    const profit = getIncomeStatement(db, { ...access, fromDate: cutoverDate, toDate: cutoverDate });
    const position = getManagementBalanceSheet(db, { ...access, asOfDate: cutoverDate });
    const cash = getManagementCashflow(db, { ...access, fromDate: cutoverDate, toDate: cutoverDate });
    const obligations = getDebtMaturity(db, { ...access, asOfDate: cutoverDate });
    const concentration = getConcentrationReport(db, { ...access, fromDate: cutoverDate, toDate: cutoverDate });
    const downside = runDownsideScenario(db, {
      ...access, asOfDate: cutoverDate, preset: 'MILD', horizonDays: 90,
    });

    const tax = vatForSale(800);
    const expectedNetSales = 800 - tax.vatPesewas - tax.nhilPesewas - tax.getfundPesewas;
    const expectedCogs = inputTaxForCost(productCost).taxablePesewas;
    expect(profit.accrual).toMatchObject({
      netSalesPesewas: expectedNetSales,
      cogsPesewas: expectedCogs,
      grossProfitPesewas: expectedNetSales - expectedCogs,
      operatingExpensesPesewas: 300,
      operatingProfitPesewas: expectedNetSales - expectedCogs - 300,
    });
    expect(position).toMatchObject({ integrityOk: true, equationDifferencePesewas: 0 });
    expect(cash).toMatchObject({ integrityOk: true, reconciliationDifferencePesewas: 0 });
    expect(cash.openingCashPesewas + cash.netExternalCashflowPesewas).toBe(cash.endingCashPesewas);
    expect(obligations).toMatchObject({ totalOutstandingPesewas: 1200, dueNext30DaysPesewas: 1200 });
    expect(concentration.anonymousWalkInRevenuePesewas).toBe(800);
    expect(concentration.dimensions.find((row) => row.dimension === 'PRODUCT')?.topOneBps).toBe(10_000);
    expect(downside.disclaimer).toMatch(/not a forecast/i);
    const repeated = runDownsideScenario(db, {
      ...access, asOfDate: cutoverDate, preset: 'MILD', horizonDays: 90,
    });
    expect(repeated.projected).toEqual(downside.projected);

    const drilldown = getManagementDrilldown(db, {
      ...access, accountCode: 'SALES_NET', fromDate: cutoverDate, toDate: cutoverDate,
    });
    expect(drilldown.rows).toHaveLength(1);
    expect(drilldown.rows[0]).toMatchObject({ sourceType: 'SALE', sourceId: expect.any(String), amountPesewas: expectedNetSales });
  });
});

describe('depending on one way of paying', () => {
  function sellPaidBy(paymentMethod: string) {
    activate();
    const shiftId = openShift(db, {
      workerId: CASHIER, locationId: LOCATION, shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: DEVICE,
    }).shiftId;
    completeSaleCore(db, {
      shiftId, workerId: CASHIER, workerName: 'Dev Counter', locationId: LOCATION,
      channel: 'WALK_IN', lines: [{ productId, quantity: 1, unitPricePesewas: 800 }],
      paymentMethod, paymentReference: paymentMethod === 'CASH' ? null : 'REF-1',
      cashGivenPesewas: paymentMethod === 'CASH' ? 800 : null, deviceId: DEVICE, shopName: 'Shop',
    });
    return getConcentrationReport(db, {
      actorWorkerId: OWNER, deviceId: DEVICE, locationId: LOCATION, fromDate: cutoverDate, toDate: cutoverDate,
    }).dimensions.find((row) => row.dimension === 'PAYMENT_RAIL');
  }

  it('does not warn a shop that takes only cash', () => {
    expect(sellPaidBy('CASH')).toMatchObject({ topOneBps: 10_000, risk: 'OK' });
  });

  it('still warns a shop that takes only one MoMo network', () => {
    expect(sellPaidBy('MOMO_MTN')).toMatchObject({ topOneBps: 10_000, risk: 'DANGER' });
  });
});

describe('a void waiting for approval', () => {
  it('counts the sale until it is approved, then takes it out of every figure', () => {
    activate();
    const access = { actorWorkerId: OWNER, deviceId: DEVICE, locationId: LOCATION };
    const figures = () => {
      const { accrual } = getIncomeStatement(db, { ...access, fromDate: cutoverDate, toDate: cutoverDate });
      const position = getManagementBalanceSheet(db, { ...access, asOfDate: cutoverDate });
      return {
        sales: accrual.netSalesPesewas, profit: accrual.netManagementProfitPesewas,
        waiting: position.waitingVoids, money: position.keptAndFree!.cashOnHandPesewas, stake: position.equity.totalPesewas,
        stock: position.assets.lines.find((line) => line.code === 'INVENTORY')?.amountPesewas,
      };
    };
    const before = figures();
    const shiftId = openShift(db, {
      workerId: CASHIER, locationId: LOCATION, shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: DEVICE,
    }).shiftId;
    const { saleId } = completeSaleCore(db, {
      shiftId, workerId: CASHIER, workerName: 'Dev Counter', locationId: LOCATION,
      channel: 'WALK_IN', lines: [{ productId, quantity: 1, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 800, deviceId: DEVICE, shopName: 'Shop',
    });
    const sold = figures();
    expect(sold.money).toBe(before.money + 800);

    const request = createSaleVoidRequest(db, {
      saleId, reason: 'Customer changed mind', requesterWorkerId: CASHIER, deviceId: DEVICE,
    });
    // Nothing moves yet, but the owner is told the sale may go.
    expect(sold.waiting).toEqual({ count: 0, totalPesewas: 0 });
    expect(figures()).toEqual({ ...sold, waiting: { count: 1, totalPesewas: 800 } });

    reviewSaleVoidRequest(db, {
      requestId: request.id, decision: 'APPROVE', reviewerWorkerId: OWNER, deviceId: DEVICE,
    });
    expect(figures()).toEqual(before);
  });
});

describe('kept profit and free cash', () => {
  const access = () => ({ actorWorkerId: OWNER, pin: PIN, deviceId: DEVICE, locationId: LOCATION });

  function unpaidBill(payee: string, amountPesewas: number, dueDate: string | null) {
    createBusinessExpense(db, {
      locationId: LOCATION, category: 'UTILITIES', payee, incurredDate: cutoverDate,
      dueDate, amountPesewas, actorWorkerId: OWNER, deviceId: DEVICE,
    });
  }

  it('is not offered before the ledger cutover', () => {
    const position = getManagementBalanceSheet(db, { ...access(), asOfDate: cutoverDate });
    expect(position.legacyEstimate).toBe(true);
    expect(position.keptAndFree).toBeNull();
  });

  it('subtracts drawings from profit, and every bill coming due from the money on hand', () => {
    activate(10_000);
    const till = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_TILL_DEFAULT')) as { id: string }).id;
    const shiftId = openShift(db, {
      workerId: CASHIER, locationId: LOCATION, shiftType: 'COUNTER',
      openingCashPesewas: 0, financialAccountId: till, deviceId: DEVICE,
    }).shiftId;
    completeSaleCore(db, {
      shiftId, workerId: CASHIER, workerName: 'Dev Counter', locationId: LOCATION,
      channel: 'WALK_IN', lines: [{ productId, quantity: 1, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 800, deviceId: DEVICE, shopName: 'Kept Shop',
    });
    postJournal(db, {
      locationId: LOCATION, businessDate: cutoverDate, occurredAt: `${cutoverDate}T13:00:00.000Z`,
      sourceType: 'TEST_DRAWING', sourceId: 'drawing-1', postingType: 'OWNER_DRAWING',
      description: 'Owner took cash home', actorWorkerId: OWNER, deviceId: DEVICE,
      lines: [
        { accountCode: 'OWNER_DRAWINGS', debitPesewas: 200 },
        { accountCode: 'CASH_TILL_DEFAULT', creditPesewas: 200 },
      ],
    });
    const asOfDate = addDays(cutoverDate, 10);
    unpaidBill('Overdue water', 100, addDays(cutoverDate, 3));
    unpaidBill('Due in 5 days', 150, addDays(asOfDate, 5));
    unpaidBill('Due in 20 days', 250, addDays(asOfDate, 20));
    unpaidBill('Due in 40 days', 999, addDays(asOfDate, 40));
    unpaidBill('No due date', 70, null);

    const position = getManagementBalanceSheet(db, { ...access(), asOfDate });
    const kept = position.keptAndFree!;
    const tax = vatForSale(800);
    const netSales = 800 - tax.vatPesewas - tax.nhilPesewas - tax.getfundPesewas;
    const cogs = inputTaxForCost(productCost).taxablePesewas;
    const profit = netSales - cogs - (100 + 150 + 250 + 999 + 70);
    const taxOwed = Math.max(0,
      position.liabilities.lines.find((line) => line.code === 'TAX_PAYABLE')?.amountPesewas ?? 0);
    const cash = 10_000 + 800 - 200;

    expect(position.integrityOk).toBe(true);
    // The VAT build collects tax on the sale that isn't the shop's to spend.
    if (VAT_ENABLED) expect(taxOwed).toBeGreaterThan(0);
    expect(kept).toMatchObject({
      cutoverDate,
      profitSinceCutoverPesewas: profit,
      ownerDrawingsPesewas: 200,
      profitKeptPesewas: profit - 200,
      cashOnHandPesewas: cash,
      notCountedRecentlyPesewas: cash,
      overdueBillsPesewas: 100,
      dueNext7DaysPesewas: 150,
      dueNext30DaysPesewas: 400,
      undatedBillsPesewas: 70,
      taxOwedPesewas: taxOwed,
      freeCashAfter7DaysPesewas: cash - 100 - 70 - taxOwed - 150,
      freeCashAfter30DaysPesewas: cash - 100 - 70 - taxOwed - 400,
      bankInUse: true,
    });
    expect(position.equity.lines.find((line) => line.code === 'CURRENT_EARNINGS')?.amountPesewas)
      .toBe(profit);
    expect(kept.cashAccounts.find((line) => line.code === 'CASH_TILL_DEFAULT'))
      .toMatchObject({ amountPesewas: cash, note: 'Not counted recently' });
    expect(kept.cashAccounts.find((line) => line.code === 'CASH_SAFE_DEFAULT'))
      .toMatchObject({ amountPesewas: 0, note: null });
  });

  it('leaves an empty bank out when the shop does not bank, but always counts a bank holding money', () => {
    activate(10_000);
    const bankLine = () => getManagementBalanceSheet(db, { ...access(), asOfDate: cutoverDate })
      .keptAndFree!.cashAccounts.find((line) => line.code === 'CASH_BANK_DEFAULT');

    expect(bankLine()).toMatchObject({ amountPesewas: 0 });
    setPaymentSettings(db, { bankInUse: false });
    expect(bankLine()).toBeUndefined();

    const bank = (db.prepare(
      'SELECT id FROM financial_accounts WHERE ledger_account_id = ?',
    ).get(ledgerAccountId('CASH_BANK_DEFAULT')) as { id: string }).id;
    createLiabilityAgreement(db, {
      locationId: LOCATION, kind: 'BANK_LOAN', creditorName: 'Kept Bank',
      originalPrincipalPesewas: 1200, receivedFinancialAccountId: bank,
      startDate: cutoverDate,
      schedule: [{ dueDate: addDays(cutoverDate, 20), principalPesewas: 1200, interestPesewas: 0 }],
      actorWorkerId: OWNER, deviceId: DEVICE,
    });
    const kept = getManagementBalanceSheet(db, { ...access(), asOfDate: cutoverDate }).keptAndFree!;
    expect(kept.bankInUse).toBe(false);
    expect(kept.cashAccounts.find((line) => line.code === 'CASH_BANK_DEFAULT'))
      .toMatchObject({ amountPesewas: 1200 });
    expect(kept.cashOnHandPesewas).toBe(11_200);
    expect(kept.dueNext30DaysPesewas).toBe(1200);
    expect(kept.freeCashAfter30DaysPesewas).toBe(10_000 - kept.taxOwedPesewas);
  });
});
