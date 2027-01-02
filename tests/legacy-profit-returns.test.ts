// Before the books are started, Profit & loss is worked out from the sales
// records. It has to come out net of customer returns, like the daily summary.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';
import { recordCustomerReturn } from '../src/main/services/customerReturns';
import { generateDailySummary } from '../src/main/services/dailySummaries';
import { getIncomeStatement } from '../src/main/services/managementReports';
import { completeSale } from '../src/main/services/sales';
import { createFirstOwner } from '../src/main/services/setup';
import { openShift } from '../src/main/services/shifts';
import { voidSale } from '../src/main/services/voids';
import { VAT_ENABLED } from '../src/shared/lib/vat';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const L = 'loc-main-counter';
const D = 'test-device';
const AMA = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const CUST = 'cu-returns';
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day();
// Doesn't divide evenly by 1.2, so the VAT build has to round.
const COST = 601;
const PRICE = 803;
const net = (gross: number) => (VAT_ENABLED ? Math.round(gross / 1.2) : gross);

let db: ReturnType<typeof Database>;
let template: Buffer;
let owner = '';
let star = '';
let shift = '';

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

beforeEach(() => {
  star = db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").pluck().get() as string;
  db.prepare('UPDATE products SET cost_price_pesewas = ?, walk_in_price_pesewas = ? WHERE id = ?').run(COST, PRICE, star);
  db.prepare(
    `INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code, worker_id,
       unit_cost_pesewas, total_value_pesewas, supervisor_approval_id, created_by, updated_by, device_id)
     VALUES ('sm-returns', ?, ?, 240, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(star, L, SUP, COST, 240 * COST, SUP, AMA, AMA, D);
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, current_balance_pesewas,
       credit_limit_pesewas, blocked, empties_owed_count, created_by, updated_by, device_id)
     VALUES (?, 'Auntie Return', '+233500000056', 'WALK_IN_REGULAR', 0, 1000000, 0, 0, ?, ?, ?)`,
  ).run(CUST, AMA, AMA, D);
  shift = openShift(db, {
    workerId: AMA, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 10_000, deviceId: D,
  }).shiftId;
});

const sell = async (paymentMethod: 'CASH' | 'CREDIT') => (await completeSale(db, {
  shiftId: shift, workerId: AMA, workerName: 'Ama', locationId: L, channel: 'WALK_IN',
  lines: [{ productId: star, quantity: 10, unitPricePesewas: PRICE }],
  paymentMethod, cashGivenPesewas: paymentMethod === 'CASH' ? 10 * PRICE : undefined,
  customerId: CUST, deviceId: D, shopName: 'T',
})).saleId;
const giveBack = (originalSaleId: string | null, refundMethod: 'CASH' | 'CREDIT', quantity = 1) => recordCustomerReturn(db, {
  customerId: CUST, originalSaleId, locationId: L, workerId: AMA, shiftId: shift,
  supervisorWorkerId: SUP, supervisorPin: '9999', refundMethod, reason: 'bad bottle',
  lines: [{ productId: star, quantity, unitPricePesewas: PRICE }], deviceId: D,
});
const profit = (date = today) => {
  const result = getIncomeStatement(db, { actorWorkerId: owner, deviceId: D, locationId: L, fromDate: date, toDate: date });
  expect(result.legacyEstimate).toBe(true);
  return result.accrual;
};
const figures = (date = today) => {
  const { netSalesPesewas, cogsPesewas, grossProfitPesewas, netManagementProfitPesewas } = profit(date);
  return [netSalesPesewas, cogsPesewas, grossProfitPesewas, netManagementProfitPesewas];
};
const expected = (sales: number, cost: number) => [sales, cost, sales - cost, sales - cost];
function matchesDailySummary(date = today) {
  const summary = generateDailySummary(db, { date, locationId: L, workerId: owner, deviceId: D });
  const accrual = profit(date);
  expect(accrual.netSalesPesewas).toBe(summary.totalRevenuePesewas);
  expect(accrual.cogsPesewas).toBe(summary.totalCostOfGoodsSoldPesewas);
  expect(accrual.grossProfitPesewas).toBe(summary.grossMarginPesewas);
}

describe('profit before the books start', () => {
  it.each(['CASH', 'CREDIT'] as const)('takes a %s refund off sales and its cost off cost of goods', async (method) => {
    const saleId = await sell(method);
    expect(figures()).toEqual(expected(net(10 * PRICE), net(10 * COST)));
    giveBack(saleId, method);
    expect(figures()).toEqual(expected(net(10 * PRICE) - net(PRICE), net(10 * COST) - net(COST)));
    matchesDailySummary();
  });

  it('rounds each return on its own, as the daily summary does', async () => {
    const saleId = await sell('CASH');
    for (let i = 0; i < 3; i += 1) giveBack(saleId, 'CASH');
    giveBack(null, 'CREDIT', 2);
    expect(figures()).toEqual(expected(
      net(10 * PRICE) - 3 * net(PRICE) - net(2 * PRICE),
      net(10 * COST) - 3 * net(COST) - net(2 * COST),
    ));
    matchesDailySummary();
  });

  it('comes back to nothing when the whole sale is returned', async () => {
    giveBack(await sell('CASH'), 'CASH', 10);
    expect(figures()).toEqual([0, 0, 0, 0]);
    matchesDailySummary();
  });

  it("counts a return on the day it was made, not the sale's day", async () => {
    const saleId = await sell('CASH');
    const yesterday = day(-1);
    db.prepare('UPDATE sales SET created_at = ? WHERE id = ?').run(`${yesterday}T12:00:00.000Z`, saleId);
    giveBack(saleId, 'CASH');
    expect(figures(yesterday)).toEqual(expected(net(10 * PRICE), net(10 * COST)));
    expect(figures()).toEqual(expected(-net(PRICE), -net(COST)));
    matchesDailySummary(yesterday);
    matchesDailySummary();
  });

  it('leaves a voided sale out once', async () => {
    const kept = await sell('CASH');
    giveBack(kept, 'CASH');
    const before = figures();
    const voided = await sell('CASH');
    voidSale(db, {
      saleId: voided, reason: 'customer left', supervisorWorkerId: SUP, supervisorPin: '9999', workerId: AMA, deviceId: D,
    });
    expect(figures()).toEqual(before);
    matchesDailySummary();
    // A sale can only ever be one or the other.
    expect(() => giveBack(voided, 'CASH')).toThrow(/cancelled/);
  });
});
