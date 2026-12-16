// Customer activity (who's gone quiet) and a customer's buying pattern
// (what they buy): src/main/services/customerActivity.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSale } from '../src/main/services/sales';
import { recordCustomerReturn } from '../src/main/services/customerReturns';
import {
  classifyActivity, getCustomerProductInsights, listCustomerActivity, usualGapDays,
} from '../src/main/services/customerActivity';
import { getIntelligenceBrief, listIntelligenceItems } from '../src/main/services/intelligence';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const AMA = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const L = 'loc-main-counter';
const D = 'test-device';
const NOW = new Date('2026-12-16T12:00:00.000Z');

let db: ReturnType<typeof Database>;
let shiftId = '';
let star = '';
let club = '';
let crateUnit = '';

function daysAgo(n: number): string {
  return new Date(NOW.getTime() - n * 86_400_000).toISOString();
}

function addCustomer(id: string, name: string, phone: string) {
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, current_balance_pesewas,
       credit_limit_pesewas, blocked, empties_owed_count, created_by, updated_by, device_id)
     VALUES (?, ?, ?, 'WHOLESALE', 0, 0, 0, 0, ?, ?, ?)`,
  ).run(id, name, phone, AMA, AMA, D);
}

async function buy(customerId: string, ago: number, lines: Array<{ productId: string; quantity: number; unitId?: string; price?: number }>) {
  const saleLines = lines.map((l) => ({
    productId: l.productId, quantity: l.quantity, unitId: l.unitId ?? null,
    unitPricePesewas: l.price ?? 800,
  }));
  const total = saleLines.reduce((sum, l) => sum + l.quantity * l.unitPricePesewas, 0);
  const r = await completeSale(db, {
    shiftId, workerId: AMA, workerName: 'Ama', locationId: L, channel: 'WALK_IN', customerId,
    lines: saleLines, paymentMethod: 'CASH', cashGivenPesewas: total, deviceId: D, shopName: 'TEST',
  });
  db.prepare('UPDATE sales SET created_at = ? WHERE id = ?').run(daysAgo(ago), r.saleId);
  return r.saleId;
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  for (const p of db.prepare('SELECT id, cost_price_pesewas FROM products').all() as Array<{ id: string; cost_price_pesewas: number }>) {
    db.prepare(
      `INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code,
        worker_id, unit_cost_pesewas, total_value_pesewas, supervisor_approval_id,
        created_by, updated_by, device_id)
        VALUES (?, ?, ?, 5000, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`sm-seed-${p.id}`, p.id, L, SUP, p.cost_price_pesewas, 5000 * p.cost_price_pesewas, SUP, AMA, AMA, D);
  }
  star = (db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").get() as { id: string }).id;
  club = (db.prepare("SELECT id FROM products WHERE sku <> 'STAR-330' ORDER BY sku LIMIT 1").get() as { id: string }).id;
  crateUnit = 'pu-star-crate';
  db.prepare(
    `INSERT INTO product_units (id, product_id, unit_name, conversion_factor, price_pesewas,
       is_purchase_unit, is_sale_unit, display_order, created_by, updated_by, device_id)
     VALUES (?, ?, 'CRATE', 24, 19200, 1, 1, 1, ?, ?, ?)`,
  ).run(crateUnit, star, AMA, AMA, D);
  shiftId = openShift(db, { workerId: AMA, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  _setPrinter({ async print() { return { ok: true } as const; } });
});
afterEach(() => { _resetPrinter(); db.close(); });

describe('classifyActivity', () => {
  const at = (n: number) => daysAgo(n);

  it('has no usual gap under three visits', () => {
    expect(usualGapDays(2, at(20), at(10))).toBeNull();
    expect(usualGapDays(3, at(20), at(10))).toBe(5);
  });

  it('calls a recent first-timer new', () => {
    expect(classifyActivity({ visits: 1, firstPurchase: at(5), lastPurchase: at(5), spend30: 100, spendPrev30: 0 }, NOW).status).toBe('NEW');
  });

  it('never bought', () => {
    expect(classifyActivity({ visits: 0, firstPurchase: null, lastPurchase: null, spend30: 0, spendPrev30: 0 }, NOW).status).toBe('NEVER');
  });

  it('judges a weekly buyer by their own rhythm', () => {
    // 5 visits over 28 days: usual gap 7, quiet after 14, lost after 90.
    const base = { visits: 5, firstPurchase: at(28 + 14), spend30: 0, spendPrev30: 0 };
    expect(classifyActivity({ ...base, firstPurchase: at(28 + 14), lastPurchase: at(14) }, NOW).status).toBe('ACTIVE');
    expect(classifyActivity({ ...base, firstPurchase: at(28 + 15), lastPurchase: at(15) }, NOW).status).toBe('GONE_QUIET');
    expect(classifyActivity({ ...base, firstPurchase: at(28 + 91), lastPurchase: at(91) }, NOW).status).toBe('LOST');
  });

  it('gives a monthly buyer longer before flagging them', () => {
    // 4 visits over 90 days: gap 30, quiet after 45, lost after 120.
    const v = (last: number) => classifyActivity({ visits: 4, firstPurchase: at(last + 90), lastPurchase: at(last), spend30: 0, spendPrev30: 0 }, NOW);
    expect(v(40).status).toBe('ACTIVE');
    expect(v(46).status).toBe('GONE_QUIET');
    expect(v(121).status).toBe('LOST');
  });

  it('falls back to 30 / 90 days without a usual gap', () => {
    const v = (last: number) => classifyActivity({ visits: 2, firstPurchase: at(last + 60), lastPurchase: at(last), spend30: 0, spendPrev30: 0 }, NOW);
    expect(v(30).status).toBe('ACTIVE');
    expect(v(31).status).toBe('GONE_QUIET');
    expect(v(91).status).toBe('LOST');
  });

  it('flags a customer still visiting but spending under half', () => {
    const base = { visits: 10, firstPurchase: at(60), lastPurchase: at(2) };
    expect(classifyActivity({ ...base, spend30: 400, spendPrev30: 1000 }, NOW).status).toBe('SLOWING');
    expect(classifyActivity({ ...base, spend30: 500, spendPrev30: 1000 }, NOW).status).toBe('ACTIVE');
  });
});

describe('listCustomerActivity', () => {
  it('counts each status, leaves voids out and nets returns', async () => {
    addCustomer('cu-regular', 'Regular', '+233500000101');
    addCustomer('cu-quiet', 'Quiet', '+233500000102');
    addCustomer('cu-never', 'Never', '+233500000103');
    for (const ago of [21, 14, 7, 3]) await buy('cu-regular', ago, [{ productId: star, quantity: 10 }]);
    for (const ago of [70, 63, 56, 49]) await buy('cu-quiet', ago, [{ productId: star, quantity: 1 }]);
    const voided = await buy('cu-quiet', 1, [{ productId: star, quantity: 50 }]);
    db.prepare("UPDATE sales SET voided = 1, voided_at = ?, voided_by = ?, void_reason = 'test' WHERE id = ?").run(daysAgo(1), SUP, voided);

    const sale = await buy('cu-regular', 2, [{ productId: star, quantity: 5 }]);
    const ret = recordCustomerReturn(db, {
      customerId: 'cu-regular', originalSaleId: sale, locationId: L, workerId: AMA, shiftId,
      supervisorWorkerId: SUP, supervisorPin: '9999', refundMethod: 'CASH', reason: 'warm',
      lines: [{ productId: star, quantity: 5, unitPricePesewas: 800 }], deviceId: D,
    });
    db.prepare('UPDATE customer_returns SET created_at = ? WHERE id = ?').run(daysAgo(2), ret.returnId);

    const { rows, counts } = listCustomerActivity(db, NOW);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by('cu-regular').status).toBe('ACTIVE');
    expect(by('cu-regular').lifetimeSpendPesewas).toBe(4 * 8000);
    expect(by('cu-regular').usualGapDays).toBe(5); // 5 visit days over 19 days
    expect(by('cu-quiet').status).toBe('GONE_QUIET');
    expect(by('cu-quiet').visits).toBe(4);
    expect(by('cu-quiet').daysSinceLast).toBe(49);
    expect(by('cu-quiet').lifetimeSpendPesewas).toBe(4 * 800);
    expect(by('cu-never').status).toBe('NEVER');
    expect(counts.GONE_QUIET).toBeGreaterThanOrEqual(1);
    // Sorted by lifetime spend: the regular first.
    expect(rows.findIndex((r) => r.id === 'cu-regular')).toBeLessThan(rows.findIndex((r) => r.id === 'cu-quiet'));
    expect(by('cu-regular').customerClass).toBe('A');
  });
});

describe('getCustomerProductInsights', () => {
  it('shows products in their own units, spend, trend and monthly totals', async () => {
    addCustomer('cu-shop', 'Shop', '+233500000201');
    await buy('cu-shop', 10, [{ productId: star, quantity: 2, unitId: crateUnit, price: 19200 }, { productId: star, quantity: 4 }]);
    await buy('cu-shop', 40, [{ productId: star, quantity: 1, unitId: crateUnit, price: 19200 }]);

    const r = getCustomerProductInsights(db, 'cu-shop', { days: 30 }, NOW);
    expect(r.visits).toBe(1);
    expect(r.spendPesewas).toBe(2 * 19200 + 4 * 800);
    expect(r.products).toHaveLength(1);
    expect(r.products[0]!.quantityCanonical).toBe(52);
    expect(r.products[0]!.quantityDisplay).toBe('2 CRATE + 4 UNIT');
    expect(r.products[0]!.previousSpendPesewas).toBe(19200);
    expect(r.monthly).toHaveLength(12);
    expect(r.monthly[11]!.month).toBe('2026-12');
    expect(r.monthly.reduce((s, m) => s + m.spendPesewas, 0)).toBe(3 * 19200 + 4 * 800);

    const all = getCustomerProductInsights(db, 'cu-shop', { days: null }, NOW);
    expect(all.products[0]!.quantityDisplay).toBe('3 CRATE + 4 UNIT');
    expect(all.products[0]!.previousSpendPesewas).toBeNull();
  });

  it('nets returned crates off the product', async () => {
    addCustomer('cu-ret', 'Returner', '+233500000202');
    const sale = await buy('cu-ret', 3, [{ productId: star, quantity: 2, unitId: crateUnit, price: 19200 }]);
    recordCustomerReturn(db, {
      customerId: 'cu-ret', originalSaleId: sale, locationId: L, workerId: AMA, shiftId,
      supervisorWorkerId: SUP, supervisorPin: '9999', refundMethod: 'CASH', reason: 'one crate short-dated',
      lines: [{ productId: star, quantity: 1, unitPricePesewas: 19200, unitId: crateUnit }], deviceId: D,
    });
    const line = getCustomerProductInsights(db, 'cu-ret', { days: 30 }, NOW).products[0]!;
    expect(line.spendPesewas).toBe(19200);
    expect(line.quantityDisplay).toBe('1 CRATE');
  });

  it('lists regular products the customer stopped buying', async () => {
    addCustomer('cu-switch', 'Switcher', '+233500000203');
    // Weekly visits for 8 weeks; the other product stops after week 4.
    for (let week = 8; week >= 1; week--) {
      const lines: Array<{ productId: string; quantity: number; price?: number }> = [{ productId: star, quantity: 1 }];
      if (week > 4) lines.push({ productId: club, quantity: 1, price: 2000 });
      await buy('cu-switch', week * 7, lines);
    }
    const r = getCustomerProductInsights(db, 'cu-switch', { days: 90 }, NOW);
    expect(r.usualGapDays).toBe(7);
    expect(r.stoppedBuying.map((s) => s.productId)).toEqual([club]);
    expect(r.stoppedBuying[0]!.timesBought).toBe(4);
    expect(r.stoppedBuying[0]!.daysSince).toBe(35);
  });

  it('does not list everything when the customer stopped coming altogether', async () => {
    addCustomer('cu-gone', 'Gone', '+233500000204');
    for (let week = 12; week >= 8; week--) await buy('cu-gone', week * 7, [{ productId: star, quantity: 1 }]);
    const r = getCustomerProductInsights(db, 'cu-gone', { days: null }, NOW);
    expect(r.status).toBe('GONE_QUIET');
    expect(r.stoppedBuying).toEqual([]);
  });

  it('refuses an unknown customer', () => {
    expect(() => getCustomerProductInsights(db, 'cu-nobody', {}, NOW)).toThrow(/not found/);
  });
});

describe('Home brief', () => {
  it('leaves customer items off the brief but keeps them in intelligence', () => {
    const insert = db.prepare(
      `INSERT INTO intelligence_items (id, fingerprint, location_id, model_key, model_version, category,
         audience, severity, status, title, recommendation, confidence_bps, source_data_through,
         detected_at, last_evaluated_at, created_by, updated_by, device_id)
       VALUES (?, ?, ?, 'm', '1', ?, 'SUPERVISOR', 'HIGH', 'OPEN', ?, 'Check in', 8000, ?, ?, ?, ?, ?, ?)`,
    );
    const t = NOW.toISOString();
    insert.run('ii-cust', 'customer-winback:x', L, 'CUSTOMER', 'X is buying less often', t, t, t, SUP, SUP, D);
    insert.run('ii-stock', 'inventory-low:x', L, 'INVENTORY', 'Star may run out', t, t, t, SUP, SUP, D);
    const actor = { workerId: SUP, role: 'SUPERVISOR' as const };
    const brief = getIntelligenceBrief(db, actor, D);
    expect(brief.items.map((i) => i.id)).toEqual(['ii-stock']);
    expect(brief.openCount).toBe(1);
    expect(listIntelligenceItems(db, actor, D).items.map((i) => i.id)).toContain('ii-cust');
  });
});
