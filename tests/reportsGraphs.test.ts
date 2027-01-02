// Reports → Charts data: net of returns, crates counted as bottles, the
// period before, and busy hours.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSale } from '../src/main/services/sales';
import { recordCustomerReturn } from '../src/main/services/customerReturns';
import { getGraphsReport, getMarginReport, getReportsOverview } from '../src/main/services/reports';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const AMA = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const L = 'loc-main-counter';
const D = 'test-device';
const CUST = 'cu-graphs';

let db: ReturnType<typeof Database>;
let star = '';
let shiftId = '';

const localDate = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const report = (fromDate = localDate(), toDate = localDate()) =>
  getGraphsReport(db, { actorWorkerId: SUP, fromDate, toDate });

async function sell(bottles: number): Promise<string> {
  return (await completeSale(db, {
    shiftId, workerId: AMA, workerName: 'Ama', locationId: L, channel: 'WALK_IN',
    lines: [{ productId: star, quantity: bottles, unitPricePesewas: 800 }],
    paymentMethod: 'CASH', cashGivenPesewas: bottles * 800, customerId: CUST, deviceId: D, shopName: 'T',
  })).saleId;
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  const p = db.prepare("SELECT id, cost_price_pesewas AS cost FROM products WHERE sku = 'STAR-330'").get() as { id: string; cost: number };
  star = p.id;
  db.prepare(
    `INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code,
      worker_id, unit_cost_pesewas, total_value_pesewas, supervisor_approval_id, created_by, updated_by, device_id)
     VALUES ('sm-seed', ?, ?, 240, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(star, L, SUP, p.cost, 240 * p.cost, SUP, AMA, AMA, D);
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, current_balance_pesewas,
       credit_limit_pesewas, blocked, empties_owed_count, created_by, updated_by, device_id)
     VALUES (?, 'Auntie Graph', '+233500000056', 'WALK_IN_REGULAR', 0, 0, 0, 0, ?, ?, ?)`,
  ).run(CUST, AMA, AMA, D);
  _setPrinter({ async print() { return { ok: true } as const; } });
  shiftId = openShift(db, { workerId: AMA, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: D }).shiftId;
});
afterEach(() => { _resetPrinter(); db.close(); });

describe('getGraphsReport', () => {
  it('is net of customer returns, and agrees with Overview and Margin', async () => {
    const saleId = await sell(10);
    recordCustomerReturn(db, {
      customerId: CUST, originalSaleId: saleId, locationId: L, workerId: AMA, shiftId,
      supervisorWorkerId: SUP, supervisorPin: '9999', refundMethod: 'CASH', reason: 'five bottles were warm',
      lines: [{ productId: star, quantity: 5, unitPricePesewas: 800 }], deviceId: D,
    });
    const g = report();
    const margin = getMarginReport(db, { actorWorkerId: SUP, fromDate: localDate(), toDate: localDate() });
    expect(g.totals.revenuePesewas).toBe(4000);
    expect(g.totals.revenuePesewas).toBe(getReportsOverview(db, { actorWorkerId: SUP }).revenue.todayPesewas);
    expect(g.totals.netProfitPesewas).toBe(margin.byProduct[0]!.marginPesewas);
    expect(g.topProductsByProfit[0]).toMatchObject({ productId: star, unitsSold: 5, revenuePesewas: 4000 });
    expect(g.categoryProfit[0]!.revenuePesewas).toBe(4000);
  });

  it('counts a crate as its bottles when working out days of cover', async () => {
    const saleId = await sell(1);
    const factor = 24;
    db.prepare(
      `INSERT INTO product_units (id, product_id, unit_name, conversion_factor, price_pesewas, created_by, updated_by, device_id)
       VALUES ('pu-test-crate', ?, 'TESTCRATE', ?, 19200, ?, ?, ?)`,
    ).run(star, factor, AMA, AMA, D);
    db.prepare("UPDATE sale_lines SET applied_unit_id = 'pu-test-crate' WHERE sale_id = ?").run(saleId);
    const row = report().stockoutForecast.find((r) => r.productId === star)!;
    expect(row.unitsSold).toBe(24);
    expect(row.daysCover).toBeCloseTo(row.unitsOnHand / 24, 1);
  });

  it('compares a week or less with the same weekdays a week earlier', async () => {
    const old = await sell(4);
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    db.prepare('UPDATE sales SET created_at = ? WHERE id = ?').run(weekAgo.toISOString(), old);
    await sell(6);
    const g = report();
    expect(g.previous).toMatchObject({
      fromDate: localDate(-7), toDate: localDate(-7), revenuePesewas: 3200, numSales: 1, revenueChangePct: 50,
    });
    expect(g.previous.series).toHaveLength(g.series.length);
  });

  it('compares a longer period with as many days straight before it', () => {
    const g = getGraphsReport(db, { actorWorkerId: SUP, fromDate: '2026-11-01', toDate: '2026-11-30' });
    expect([g.previous.fromDate, g.previous.toDate]).toEqual(['2026-10-02', '2026-10-31']);
    expect(g.previous.revenueChangePct).toBe(0);
  });

  it('counts a supplier payment as money out on the day it was paid', () => {
    db.prepare("INSERT INTO suppliers (id, name, created_by, updated_by, device_id) VALUES ('sup-g', 'Graph Supplies', ?, ?, ?)").run(SUP, SUP, D);
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    db.prepare(
      `INSERT INTO supplier_payments (id, supplier_id, amount_pesewas, payment_method, paid_at, approved_by, created_by, updated_by, device_id)
       VALUES ('spay-g', 'sup-g', 5000, 'CASH', ?, ?, ?, ?, ?)`,
    ).run(noon.toISOString(), SUP, SUP, SUP, D);
    const g = report(localDate(-1), localDate());
    expect(g.totals.supplierPaymentsPesewas).toBe(5000);
    expect(g.series.map((d) => d.supplierPaymentsPesewas)).toEqual([0, 5000]);
    expect(g.moneyOut).toEqual([{ kind: 'Supplier payments', amountPesewas: 5000 }]);
    expect(report(localDate(-1), localDate(-1)).moneyOut).toEqual([]);
  });

  it('groups sales by local weekday and hour', async () => {
    await sell(1);
    await sell(2);
    const now = new Date();
    expect(report().busyHours).toEqual([
      { weekday: now.getDay(), hour: now.getHours(), numSales: 2, revenuePesewas: 2400 },
    ]);
  });
});
