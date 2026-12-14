// Recent sales search: every filter narrows the list, filters combine, and
// paging reports when more sales match.

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSale } from '../src/main/services/sales';
import { _setPrinter, _resetPrinter } from '../src/main/printer/printer';
import { searchSales, listRecentSales, listSaleWorkers } from '../src/main/services/voids';
import { submitSaleVoid } from '../src/main/services/directActions';

const __filename = fileURLToPath(import.meta.url);
const migrationsDir = path.resolve(path.dirname(__filename), '../migrations');

const W = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const L = 'loc-main-counter';
const D = 'test-device';
const CUST = 'cust-search-1';

let db: ReturnType<typeof Database>;
let shiftId: string;
let star: string;
let club: string;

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
        VALUES (?, ?, ?, 100, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`sm-seed-${p.id}`, p.id, L, SUP, p.cost_price_pesewas, 100 * p.cost_price_pesewas, SUP, W, W, D);
  }
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, current_balance_pesewas,
       credit_limit_pesewas, blocked, empties_owed_count, created_by, updated_by, device_id)
     VALUES (?, 'Auntie Esi', '+233244123456', 'WALK_IN_REGULAR', 0, 0, 0, 0, ?, ?, ?)`,
  ).run(CUST, W, W, D);
  star = (db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").get() as { id: string }).id;
  club = (db.prepare("SELECT id FROM products WHERE sku = 'CLUB-330'").get() as { id: string }).id;
  shiftId = openShift(db, { workerId: W, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  _setPrinter({ async print() { return { ok: true } as const; } });
});
afterEach(() => { _resetPrinter(); db.close(); });

async function sale(opts: { productId?: string; qty?: number; momo?: boolean; customerId?: string; at?: string } = {}) {
  const productId = opts.productId ?? star;
  const price = productId === star ? 800 : 850;
  const qty = opts.qty ?? 1;
  const r = await completeSale(db, {
    shiftId, workerId: W, workerName: 'Naj', locationId: L, channel: 'WALK_IN',
    lines: [{ productId, quantity: qty, unitPricePesewas: price }],
    ...(opts.momo
      ? { paymentMethod: 'MOMO_MTN' as const, paymentReference: 'TX-1' }
      : { paymentMethod: 'CASH' as const, cashGivenPesewas: qty * price }),
    customerId: opts.customerId, deviceId: D, shopName: 'TEST',
  });
  if (opts.at) db.prepare('UPDATE sales SET created_at = ? WHERE id = ?').run(opts.at, r.saleId);
  return r.saleId;
}

const ids = (r: { sales: Array<{ id: string }> }) => r.sales.map((s) => s.id);

describe('searchSales', () => {
  it('with no filters lists the newest sales first, like listRecentSales', async () => {
    const a = await sale({ at: '2026-01-01T10:00:00.000Z' });
    const b = await sale({ at: '2026-03-01T10:00:00.000Z' });
    expect(ids(searchSales(db))).toEqual([b, a]);
    expect(listRecentSales(db, 1).map((s) => s.id)).toEqual([b]);
  });

  it('finds old sales by date range (from inclusive, to exclusive)', async () => {
    const jan = await sale({ at: '2026-01-15T09:00:00.000Z' });
    const feb = await sale({ at: '2026-02-15T09:00:00.000Z' });
    await sale({ at: '2026-03-15T09:00:00.000Z' });
    expect(ids(searchSales(db, { from: '2026-01-15T09:00:00.000Z', to: '2026-03-01T00:00:00.000Z' }))).toEqual([feb, jan]);
    expect(ids(searchSales(db, { to: '2026-01-15T09:00:00.000Z' }))).toEqual([]);
  });

  it('finds a sale by receipt number, with or without #', async () => {
    const a = await sale();
    await sale();
    expect(ids(searchSales(db, { query: a.slice(-6) }))).toEqual([a]);
    expect(ids(searchSales(db, { query: `#${a.slice(-8).toUpperCase()}` }))).toEqual([a]);
  });

  it('finds a sale by customer name or phone as typed locally', async () => {
    const mine = await sale({ customerId: CUST });
    await sale();
    expect(ids(searchSales(db, { query: 'esi' }))).toEqual([mine]);
    expect(ids(searchSales(db, { query: '0244 123' }))).toEqual([mine]);
    expect(ids(searchSales(db, { query: '+233244123456' }))).toEqual([mine]);
  });

  it('finds a sale by product name or SKU', async () => {
    const c = await sale({ productId: club });
    await sale();
    expect(ids(searchSales(db, { query: 'club premium' }))).toEqual([c]);
    expect(ids(searchSales(db, { query: 'CLUB-330' }))).toEqual([c]);
  });

  it('treats % and _ in the search as plain text', async () => {
    await sale();
    expect(searchSales(db, { query: '%' }).sales).toEqual([]);
    expect(searchSales(db, { query: '_' }).sales).toEqual([]);
  });

  it('filters by payment group, exact total and worker', async () => {
    const cash = await sale({ qty: 3 });
    const momo = await sale({ momo: true });
    expect(ids(searchSales(db, { payment: 'MOMO' }))).toEqual([momo]);
    expect(ids(searchSales(db, { payment: 'CASH' }))).toEqual([cash]);
    expect(ids(searchSales(db, { totalPesewas: 2400 }))).toEqual([cash]);
    expect(ids(searchSales(db, { workerId: SUP }))).toEqual([]);
    expect(ids(searchSales(db, { workerId: W, payment: 'CASH', totalPesewas: 800 }))).toEqual([]);
    expect(listSaleWorkers(db)).toEqual([expect.objectContaining({ id: W })]);
  });

  it('filters by voided and void-pending', async () => {
    const voided = await sale();
    const pending = await sale();
    const active = await sale();
    submitSaleVoid(db, { saleId: voided, reason: 'wrong item', requesterWorkerId: SUP, deviceId: D });
    submitSaleVoid(db, { saleId: pending, reason: 'customer changed mind', requesterWorkerId: W, deviceId: D });
    expect(ids(searchSales(db, { status: 'VOIDED' }))).toEqual([voided]);
    expect(ids(searchSales(db, { status: 'PENDING_VOID' }))).toEqual([pending]);
    expect(ids(searchSales(db, { status: 'ACTIVE' })).sort()).toEqual([pending, active].sort());
  });

  it('pages: says when more match, and offset continues', async () => {
    for (let i = 0; i < 5; i += 1) await sale({ at: `2026-01-0${i + 1}T10:00:00.000Z` });
    const first = searchSales(db, { limit: 2 });
    expect(first.sales).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    const last = searchSales(db, { limit: 2, offset: 4 });
    expect(last.sales).toHaveLength(1);
    expect(last.hasMore).toBe(false);
    expect(new Set([...ids(first), ...ids(searchSales(db, { limit: 2, offset: 2 })), ...ids(last)]).size).toBe(5);
  });
});
