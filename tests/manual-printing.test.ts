// Printing set to manual: a sale or an edit sends nothing to the printer, and
// that is not a printer failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { logAudit } from '../src/main/db/audit';
import { openShift } from '../src/main/services/shifts';
import { completeSale, getSaleWithLines, receiptPrintRefusal } from '../src/main/services/sales';
import { editSale } from '../src/main/services/correctSale';
import { getReceiptConfig, setReceiptConfig } from '../src/main/services/receiptConfig';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';

const W = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const L = 'loc-main-counter';
const D = 'test-device';
let db: ReturnType<typeof Database>;
let shiftId: string;
let star: string;
const print = vi.fn();

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, path.resolve('migrations'));
  runSeed(db, { includeDevFixtures: true });
  star = db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").pluck().get() as string;
  db.prepare(`INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code, worker_id,
      unit_cost_pesewas, total_value_pesewas, supervisor_approval_id, created_by, updated_by, device_id)
    VALUES ('sm', ?, ?, 24, 'RECEIVED_FROM_SUPPLIER', ?, 500, 12000, ?, ?, ?, ?)`).run(star, L, SUP, SUP, W, W, D);
  shiftId = openShift(db, { workerId: W, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  print.mockReset().mockResolvedValue({ ok: true });
  _setPrinter({ print });
});
afterEach(() => { _resetPrinter(); db.close(); });

const manual = () => setReceiptConfig(db, { ...getReceiptConfig(db), autoPrint: false });
const sell = () => completeSale(db, {
  shiftId, workerId: W, workerName: 'W', locationId: L, channel: 'WALK_IN',
  lines: [{ productId: star, quantity: 3, unitPricePesewas: 800 }], paymentMethod: 'CASH', cashGivenPesewas: 2400,
  deviceId: D, shopName: 'T',
} as Parameters<typeof completeSale>[1]);
const cashier = { workerId: W, role: 'COUNTER' };

describe('manual printing', () => {
  it('prints by itself unless switched off', async () => {
    expect(getReceiptConfig(db).autoPrint).toBe(true);
    expect(await sell()).toMatchObject({ printSkipped: false, printerFailed: false });
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('a sale and an edit print nothing and queue nothing', async () => {
    manual();
    const sale = await sell();
    expect(sale).toMatchObject({ printSkipped: true, printerFailed: false });
    const edited = await editSale(db, {
      originalSaleId: sale.saleId, lineChanges: [{ saleLineId: getSaleWithLines(db, sale.saleId).lines[0]!.saleLineId, quantity: 2 }],
      addedLines: [], reason: 'One less', workerId: SUP, workerName: 'Sup', deviceId: D, shopName: 'T',
    });
    expect(edited).toMatchObject({ printSkipped: true, printerFailed: false });
    expect(print).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) FROM pending_receipt_reprints').pluck().get()).toBe(0);
  });

  it('a cashier may print the first copy of their own sale, once', async () => {
    const auto = await sell();
    expect(receiptPrintRefusal(db, auto.saleId, cashier)).toMatch(/requires SUPERVISOR/);
    manual();
    const { saleId } = await sell();
    const attempt = (printed: boolean) => logAudit(db, {
      workerId: W, action: 'RECEIPT_REPRINTED_ON_DEMAND', entityType: 'sales', entityId: saleId, afterValue: { printed }, deviceId: D,
    });
    expect(receiptPrintRefusal(db, saleId, cashier)).toBeNull();
    attempt(false); // the printer was off: they may try again
    expect(receiptPrintRefusal(db, saleId, cashier)).toBeNull();
    attempt(true);
    expect(receiptPrintRefusal(db, saleId, cashier)).toMatch(/already printed/);
    expect(receiptPrintRefusal(db, saleId, { workerId: SUP, role: 'SUPERVISOR' })).toBeNull();
    expect(receiptPrintRefusal(db, saleId, { workerId: 'dev-counter-2', role: 'COUNTER' })).toMatch(/your own sales/);
  });
});
