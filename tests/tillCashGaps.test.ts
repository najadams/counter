// A customer's cash debt payment reaches the drawer that took it, a till counted
// short reaches the books once, and money reports leave out what wasn't money in.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';
import { getCurrentExpectedCash } from '../src/main/services/cashDrops';
import { recordCustomerPayment } from '../src/main/services/customerCredit';
import { recordCustomerReturn } from '../src/main/services/customerReturns';
import { generateDailySummary } from '../src/main/services/dailySummaries';
import { listFinancialAccounts, reconcileFinancialAccount, startBooksForNewShop } from '../src/main/services/ledger';
import { getIncomeStatement, getManagementCashflow } from '../src/main/services/managementReports';
import { getCashflowReport } from '../src/main/services/reports';
import { completeSale } from '../src/main/services/sales';
import { createFirstOwner } from '../src/main/services/setup';
import { computeAndCloseShift, openShift, submitClosingCount } from '../src/main/services/shifts';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const L = 'loc-main-counter';
const D = 'test-device';
const AMA = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const CUST = 'cu-gaps';
const today = new Date().toISOString().slice(0, 10);

let db: ReturnType<typeof Database>;
let template: Buffer;
let owner = '';
let star = '';

beforeAll(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  db.prepare(
    `UPDATE workers SET deleted_at = '2026-01-01T00:00:00.000Z', deleted_reason = 'test', deleted_by = 'sys-system'
      WHERE role != 'SYSTEM'`,
  ).run();
  owner = createFirstOwner(db, { fullName: 'Ama Owner', phone: '0244123456', pin: '4321', deviceId: D }).workerId;
  db.prepare('UPDATE workers SET deleted_at = NULL, deleted_reason = NULL, deleted_by = NULL WHERE id IN (?, ?)')
    .run(AMA, SUP);
  template = db.serialize();
  db.close();
});
beforeEach(() => {
  db = new Database(template);
  db.pragma('foreign_keys = ON');
  _setPrinter({ async print() { return { ok: true } as const; } });
});
afterEach(() => { _resetPrinter(); db.close(); });

const till = () => listFinancialAccounts(db, L).find((row) => row.name === 'Counter till')!;
const startBooks = () => startBooksForNewShop(db, {
  locationId: L, actorWorkerId: owner, deviceId: D,
  startingMoney: [{ financialAccountId: till().id, amountPesewas: 10_000 }],
});
const open = (workerId = AMA, cash = 10_000) => openShift(db, {
  workerId, locationId: L, shiftType: 'COUNTER', openingCashPesewas: cash, deviceId: D,
}).shiftId;
const close = (shiftId: string, counted: number) => {
  submitClosingCount(db, shiftId, counted, AMA, D);
  return computeAndCloseShift(db, shiftId, AMA, D);
};
const countTill = (observedPesewas: number) => reconcileFinancialAccount(db, {
  financialAccountId: till().id, observedPesewas, actorWorkerId: owner, pin: '4321', deviceId: D,
});
const report = () => ({ actorWorkerId: owner, deviceId: D, locationId: L, fromDate: today, toDate: today });
const overShort = () => getIncomeStatement(db, report()).accrual.operatingExpenseLines
  .find((line) => line.code === 'CASH_OVER_SHORT')?.amountPesewas ?? 0;

function stockAndCustomer() {
  const product = db.prepare("SELECT id, cost_price_pesewas AS cost FROM products WHERE sku = 'STAR-330'")
    .get() as { id: string; cost: number };
  star = product.id;
  db.prepare(
    `INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code, worker_id,
       unit_cost_pesewas, total_value_pesewas, supervisor_approval_id, created_by, updated_by, device_id)
     VALUES ('sm-gaps', ?, ?, 240, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(star, L, SUP, product.cost, 240 * product.cost, SUP, AMA, AMA, D);
  customer();
}
function customer() {
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, current_balance_pesewas,
       credit_limit_pesewas, blocked, empties_owed_count, created_by, updated_by, device_id)
     VALUES (?, 'Auntie Gap', '+233500000055', 'WALK_IN_REGULAR', 0, 1000000, 0, 0, ?, ?, ?)`,
  ).run(CUST, AMA, AMA, D);
}
const pay = (amountPesewas: number, workerId = AMA, paymentMethod = 'CASH') => recordCustomerPayment(db, {
  customerId: CUST, amountPesewas, paymentMethod,
  paymentReference: paymentMethod === 'CASH' ? null : 'REF1', workerId, deviceId: D,
});
const sell = async (shiftId: string, paymentMethod: 'CASH' | 'CREDIT') => (await completeSale(db, {
  shiftId, workerId: AMA, workerName: 'Ama', locationId: L, channel: 'WALK_IN',
  lines: [{ productId: star, quantity: 10, unitPricePesewas: 800 }],
  paymentMethod, cashGivenPesewas: paymentMethod === 'CASH' ? 8_000 : undefined,
  customerId: CUST, deviceId: D, shopName: 'T',
})).saleId;
const giveBack = (originalSaleId: string, shiftId: string, refundMethod: 'CASH' | 'CREDIT') => recordCustomerReturn(db, {
  customerId: CUST, originalSaleId, locationId: L, workerId: AMA, shiftId,
  supervisorWorkerId: SUP, supervisorPin: '9999', refundMethod, reason: 'bad bottle',
  lines: [{ productId: star, quantity: 1, unitPricePesewas: 800 }], deviceId: D,
});

describe('a customer paying a debt in cash', () => {
  beforeEach(customer);

  it("goes into the cashier's drawer, and the books agree", () => {
    startBooks();
    const shift = open();
    pay(2_000);
    expect(getCurrentExpectedCash(db, shift)).toBe(12_000);
    expect(till().balancePesewas).toBe(12_000);
    expect(close(shift, 12_000).variancePesewas).toBe(0);
  });

  it("goes into the cashier's drawer when the owner, with no shift, takes it", () => {
    const shift = open();
    pay(2_000, owner);
    expect(getCurrentExpectedCash(db, shift)).toBe(12_000);
  });

  it('goes into the drawer of whoever took it when several are open', () => {
    const ama = open();
    const sup = open(SUP, 5_000);
    pay(2_000, SUP);
    expect(getCurrentExpectedCash(db, ama)).toBe(10_000);
    expect(getCurrentExpectedCash(db, sup)).toBe(7_000);
    expect(() => pay(2_000, owner)).toThrow(/More than one shift is open/);
  });

  it('is still recorded with no shift open, and MoMo never touches a drawer', () => {
    pay(2_000);
    const shift = open();
    pay(3_000, AMA, 'MOMO_MTN');
    expect(getCurrentExpectedCash(db, shift)).toBe(10_000);
    expect(db.prepare('SELECT COUNT(*) FROM customer_payments WHERE shift_id IS NULL').pluck().get()).toBe(2);
  });
});

describe('a till counted short or over at close', () => {
  beforeEach(() => { startBooks(); });

  it('reaches the books, the profit and the Cash report once', () => {
    close(open(), 9_500);
    expect(till().balancePesewas).toBe(9_500);
    expect(overShort()).toBe(500);
    const cash = getManagementCashflow(db, report());
    expect(cash.integrityOk).toBe(true);
    expect(cash.operatingLines.map((line) => line.amountPesewas)).toEqual([-500]);
    // The owner counts the same money: nothing more to post.
    expect(countTill(9_500).variancePesewas).toBe(0);
    expect(overShort()).toBe(500);
  });

  it('posts an over too, and nothing when the count is right', () => {
    close(open(), 10_000);
    expect(db.prepare("SELECT COUNT(*) FROM journal_entries WHERE source_type = 'SHIFT'").pluck().get()).toBe(0);
    close(open(), 10_300);
    expect(till().balancePesewas).toBe(10_300);
    expect(overShort()).toBe(-300);
  });

  it("isn't posted again when the owner already counted the till mid-shift", () => {
    const shift = open();
    expect(countTill(9_500).variancePesewas).toBe(-500);
    expect(close(shift, 9_500).variancePesewas).toBe(-500);
    expect(till().balancePesewas).toBe(9_500);
    expect(overShort()).toBe(500);
  });

  it('posts only what went missing after a mid-shift count', () => {
    const shift = open();
    countTill(9_500);
    close(shift, 9_200);
    expect(till().balancePesewas).toBe(9_200);
    expect(overShort()).toBe(800);
  });

  it('a close nobody counted posts nothing', () => {
    computeAndCloseShift(db, open(), AMA, D, { allowUncounted: true });
    expect(till().balancePesewas).toBe(10_000);
    expect(overShort()).toBe(0);
  });
});

describe('money reports', () => {
  it('take cash refunds for returned goods off what customers paid', async () => {
    stockAndCustomer();
    const shift = open();
    const saleId = await sell(shift, 'CASH');
    giveBack(saleId, shift, 'CASH');
    expect(getIncomeStatement(db, report()).cash.customerCashReceivedPesewas).toBe(7_200);
    expect(getCashflowReport(db, report()).outflows.lines)
      .toContainEqual({ label: 'Cash refunds for returned goods', amountPesewas: 800, note: null });
  });

  it("don't count goods returned against a debt as credit collected", async () => {
    stockAndCustomer();
    const shift = open();
    const saleId = await sell(shift, 'CREDIT');
    pay(2_000);
    giveBack(saleId, shift, 'CREDIT');
    expect(generateDailySummary(db, { date: today, locationId: L, workerId: owner, deviceId: D }).creditCollectedPesewas).toBe(2_000);
  });
});
