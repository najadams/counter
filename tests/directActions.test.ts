// Owners, founders and supervisors void, edit and receive directly; a
// supervisor's direct action waits on the owner's to-check list. Cashiers keep
// the request-and-approve flow.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSale, getSaleWithLines } from '../src/main/services/sales';
import { editSale } from '../src/main/services/correctSale';
import {
  checkDirectAction, listDirectActions, submitSaleVoid, submitStockReceipt, uncheckedDirectActionCount,
} from '../src/main/services/directActions';
import { getCurrentExpectedCash } from '../src/main/services/cashDrops';
import { unitsOnHand } from '../src/main/services/stockMovements';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const W = 'dev-counter-1';
const SUP = 'dev-supervisor-1';
const OWNER = 'test-owner-1';
const L = 'loc-main-counter';
const D = 'test-device';

let db: ReturnType<typeof Database>;
let shiftId: string;
let star: string;
let custId: string;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  db.prepare(
    `INSERT INTO workers (id, full_name, phone, role, pin_hash, active, hired_at, created_by, updated_by, device_id)
     VALUES (?, 'Owner', '+233555000111', 'OWNER', '$2a$04$placeholder', 1, '2026-01-01', 'sys-system', 'sys-system', ?)`,
  ).run(OWNER, D);
  for (const p of db.prepare('SELECT id, cost_price_pesewas FROM products').all() as Array<{ id: string; cost_price_pesewas: number }>) {
    db.prepare(
      `INSERT INTO stock_movements (id, product_id, location_id, quantity, reason_code,
        worker_id, unit_cost_pesewas, total_value_pesewas, supervisor_approval_id,
        created_by, updated_by, device_id)
        VALUES (?, ?, ?, 24, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`sm-seed-${p.id}`, p.id, L, SUP, p.cost_price_pesewas, 24 * p.cost_price_pesewas, SUP, W, W, D);
  }
  star = (db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").get() as { id: string }).id;
  custId = 'cust-direct-1';
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, credit_limit_pesewas,
       created_by, updated_by, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(custId, 'Yaw Boateng', '+233244999000', 'WALK_IN_REGULAR', 100000, W, W, D);
  shiftId = openShift(db, { workerId: W, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  _setPrinter({ async print() { return { ok: true } as const; } });
});
afterEach(() => { _resetPrinter(); db.close(); });

async function sale(quantity = 3, payment: 'CASH' | 'CREDIT' | 'MOMO_MTN' = 'CASH') {
  const r = await completeSale(db, {
    shiftId, workerId: W, workerName: 'Naj', locationId: L, channel: 'WALK_IN',
    lines: [{ productId: star, quantity, unitPricePesewas: 800 }],
    paymentMethod: payment,
    ...(payment === 'CASH' ? { cashGivenPesewas: quantity * 800 } : {}),
    ...(payment === 'CREDIT' ? { customerId: custId } : {}),
    ...(payment === 'MOMO_MTN' ? { paymentReference: 'MTN-123' } : {}),
    deviceId: D, shopName: 'TEST',
  });
  return r.saleId;
}

const voided = (saleId: string) =>
  (db.prepare('SELECT voided FROM sales WHERE id = ?').get(saleId) as { voided: number }).voided;

describe('voiding a sale', () => {
  it("a cashier's void still waits for approval and goes on no list", async () => {
    const saleId = await sale();
    const r = submitSaleVoid(db, { saleId, reason: 'Customer changed mind', requesterWorkerId: W, deviceId: D });
    expect(r.status).toBe('PENDING');
    expect(voided(saleId)).toBe(0);
    expect(uncheckedDirectActionCount(db)).toBe(0);
  });

  it("a supervisor's void takes effect now, pays the cash back, and waits for the owner to check it", async () => {
    const saleId = await sale();
    const before = getCurrentExpectedCash(db, shiftId);
    const r = submitSaleVoid(db, { saleId, reason: 'Rung twice', requesterWorkerId: SUP, deviceId: D });
    expect(r.status).toBe('APPROVED');
    expect(r.reviewerId).toBe(SUP);
    expect(voided(saleId)).toBe(1);
    expect(getCurrentExpectedCash(db, shiftId)).toBe(before - 2400);

    const [listed] = listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' });
    expect(listed).toMatchObject({ kind: 'SALE_VOID', saleId, workerId: SUP, amountPesewas: 2400, reason: 'Rung twice', checkedAt: null });
    const audit = db.prepare("SELECT after_value FROM audit_log WHERE action = 'SALE_VOID_REQUEST_APPROVED'").get() as { after_value: string };
    expect(JSON.parse(audit.after_value)).toMatchObject({ direct: true, selfApproved: true });

    // Only owners see the list; checking it is once and audited.
    expect(() => listDirectActions(db, { actorWorkerId: SUP, status: 'ALL' })).toThrow(/owner or founder/);
    expect(checkDirectAction(db, { id: listed!.id, actorWorkerId: OWNER, deviceId: D })).toMatchObject({ checkedBy: OWNER });
    expect(uncheckedDirectActionCount(db)).toBe(0);
    expect(() => checkDirectAction(db, { id: listed!.id, actorWorkerId: OWNER, deviceId: D })).toThrow(/already checked/);
    expect(() => db.prepare("UPDATE senior_direct_actions SET summary = 'x'").run()).toThrow(/immutable/);
  });

  it("an owner's void takes effect now and is not listed", async () => {
    const saleId = await sale();
    expect(submitSaleVoid(db, { saleId, reason: 'Wrong sale', requesterWorkerId: OWNER, deviceId: D }).status).toBe('APPROVED');
    expect(voided(saleId)).toBe(1);
    expect(listDirectActions(db, { actorWorkerId: OWNER, status: 'ALL' })).toEqual([]);
  });

  it('an owner voids without a reason; a supervisor and a cashier still give one', async () => {
    const saleId = await sale();
    expect(submitSaleVoid(db, { saleId, reason: '', requesterWorkerId: OWNER, deviceId: D }).status).toBe('APPROVED');
    expect(voided(saleId)).toBe(1);
    expect(db.prepare('SELECT reason FROM sale_void_requests WHERE sale_id = ?').get(saleId)).toEqual({ reason: 'Voided by owner' });
    const other = await sale();
    expect(() => submitSaleVoid(db, { saleId: other, reason: '', requesterWorkerId: SUP, deviceId: D })).toThrow(/reason/);
    expect(() => submitSaleVoid(db, { saleId: other, reason: '', requesterWorkerId: W, deviceId: D })).toThrow(/reason/);
  });

  it('a refused direct void leaves no request behind', async () => {
    const saleId = await sale();
    // The supervisor's own drawer pays, and it is empty.
    openShift(db, { workerId: SUP, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: D });
    expect(() => submitSaleVoid(db, { saleId, reason: 'Rung twice', requesterWorkerId: SUP, deviceId: D }))
      .toThrow(/more than the drawer holds/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM sale_void_requests').get()).toEqual({ n: 0 });
    expect(voided(saleId)).toBe(0);
  });
});

describe('receiving stock', () => {
  const supplier = () => (db.prepare('SELECT id FROM suppliers ORDER BY id LIMIT 1').get() as { id: string }).id;
  const delivery = (requesterWorkerId: string, extra: Record<string, unknown> = {}) => submitStockReceipt(db, {
    supplierId: supplier(), supplierInvoiceNumber: `INV-${requesterWorkerId}`,
    lines: [{ productId: star, quantity: 12, unitCostPesewas: 650 }],
    locationId: L, requesterWorkerId, deviceId: D, ...extra,
  });

  it("a cashier's delivery waits; a supervisor's posts now and is listed; an owner's posts unlisted", () => {
    const before = unitsOnHand(db, star, L);
    expect(delivery(W).status).toBe('PENDING');
    expect(unitsOnHand(db, star, L)).toBe(before);

    const bySup = delivery(SUP);
    expect(bySup.status).toBe('APPROVED');
    expect(unitsOnHand(db, star, L)).toBe(before + 12);
    expect(listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' })).toMatchObject([
      { kind: 'STOCK_RECEIPT', entityId: bySup.id, workerId: SUP, amountPesewas: 12 * 650 },
    ]);

    expect(delivery(OWNER).status).toBe('APPROVED');
    expect(unitsOnHand(db, star, L)).toBe(before + 24);
    expect(uncheckedDirectActionCount(db)).toBe(1);
  });

  it('a big cost change still needs the senior to confirm it, and a refusal records nothing', () => {
    const cheap = { lines: [{ productId: star, quantity: 12, unitCostPesewas: 25 }] };
    expect(() => delivery(SUP, cheap)).toThrow(/COST_SWING/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM stock_receipt_requests').get()).toEqual({ n: 0 });
    const posted = delivery(SUP, { ...cheap, allowLargeCostSwing: true });
    expect(posted).toMatchObject({ status: 'APPROVED', costSwingApproved: true });
  });
});

describe('editing a sale', () => {
  const lineIds = (saleId: string) => getSaleWithLines(db, saleId).lines.map((l) => l.saleLineId);
  const edit = (saleId: string, workerId: string, extra: Partial<Parameters<typeof editSale>[1]> = {}) => editSale(db, {
    originalSaleId: saleId, lineChanges: [], addedLines: [], reason: 'Customer brought two back',
    workerId, workerName: workerId, deviceId: D, shopName: 'TEST', ...extra,
  });

  it('an owner lowers a quantity: stock comes back and the cash goes back from the drawer', async () => {
    const saleId = await sale(3);
    const stock = unitsOnHand(db, star, L);
    const cash = getCurrentExpectedCash(db, shiftId);
    const r = await edit(saleId, OWNER, { lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 1 }] });
    expect(r).toMatchObject({ totalPesewas: 800, deltaPesewas: -1600, cashBackPesewas: 1600, creditReducedPesewas: 0 });
    expect(unitsOnHand(db, star, L)).toBe(stock + 2);
    expect(getCurrentExpectedCash(db, shiftId)).toBe(cash - 1600);
    expect(voided(saleId)).toBe(1);
    expect(r.receipt.correctedFromReceiptId).toBe(saleId);
    const audit = db.prepare("SELECT after_value FROM audit_log WHERE action = 'SALE_EDITED'").get() as { after_value: string };
    expect(JSON.parse(audit.after_value)).toMatchObject({
      reason: 'Customer brought two back', changedLines: [{ productId: star, from: 3, to: 1 }], cashBackPesewas: 1600,
    });
    expect(uncheckedDirectActionCount(db)).toBe(0);
  });

  it("a supervisor's edit removes a line, adds another, and goes on the owner's list", async () => {
    const saleId = await sale(2);
    const club = (db.prepare("SELECT id FROM products WHERE sku <> 'STAR-330' ORDER BY sku LIMIT 1").get() as { id: string }).id;
    const r = await edit(saleId, SUP, {
      lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 0 }],
      addedLines: [{ productId: club, quantity: 1, unitPricePesewas: 2000 }],
      extraPayment: { method: 'CASH', cashGivenPesewas: 1000 },
      reason: 'Swapped for another drink',
    });
    expect(r).toMatchObject({ totalPesewas: 2000, deltaPesewas: 400, changePesewas: 600 });
    expect(getSaleWithLines(db, r.newSaleId).lines.map((l) => l.productId)).toEqual([club]);
    expect(listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' })).toMatchObject([
      { kind: 'SALE_EDIT', entityId: r.newSaleId, saleId, workerId: SUP, amountPesewas: 400, reason: 'Swapped for another drink' },
    ]);
  });

  describe('a sale rung before its delivery was recorded', () => {
    // 24 recorded, 30 sold with "Restock not recorded yet" ticked.
    const oversold = async () => (await completeSale(db, {
      shiftId, workerId: W, workerName: 'Naj', locationId: L, channel: 'WALK_IN',
      lines: [{ productId: star, quantity: 30, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 24000, allowUnrecordedStock: true, deviceId: D, shopName: 'TEST',
    })).saleId;

    it('can be lowered, or repriced, without confirming the restock again', async () => {
      const first = await edit(await oversold(), OWNER, {
        lineChanges: [{ saleLineId: lineIds((db.prepare('SELECT id FROM sales').get() as { id: string }).id)[0]!, quantity: 28 }],
      });
      expect(unitsOnHand(db, star, L)).toBe(24 - 28);
      await edit(first.newSaleId, OWNER, { lineChanges: [{ saleLineId: lineIds(first.newSaleId)[0]!, unitPricePesewas: 700 }] });
      expect(unitsOnHand(db, star, L)).toBe(24 - 28);
    });

    it('still asks when the edit takes more than the sale already had', async () => {
      const saleId = await oversold();
      const more = { lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 31 }], extraPayment: { method: 'CASH' as const } };
      await expect(edit(saleId, OWNER, more)).rejects.toThrow(/Restock not recorded yet/);
      expect(voided(saleId)).toBe(0);
      await edit(saleId, OWNER, { ...more, allowUnrecordedStock: true });
      expect(unitsOnHand(db, star, L)).toBe(24 - 31);
    });
  });

  it('an owner edits without a reason', async () => {
    const saleId = await sale(3);
    const r = await edit(saleId, OWNER, { lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 2 }], reason: '' });
    expect(r.deltaPesewas).toBe(-800);
  });

  it('a lower pay-later sale lowers what the customer owes', async () => {
    const saleId = await sale(3, 'CREDIT');
    const r = await edit(saleId, OWNER, { lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 2 }] });
    expect(r).toMatchObject({ creditReducedPesewas: 800, cashBackPesewas: 0 });
    const owed = db.prepare(
      "SELECT SUM(amount_pesewas) AS n FROM sale_payments WHERE sale_id = ? AND payment_method = 'CREDIT'",
    ).get(r.newSaleId) as { n: number };
    expect(owed.n).toBe(1600);
  });

  it('refuses what it cannot do', async () => {
    const saleId = await sale(3);
    const [line] = lineIds(saleId);
    await expect(edit(saleId, 'sys-system', { lineChanges: [{ saleLineId: line!, quantity: 1 }] })).rejects.toThrow(/cannot edit/);
    await expect(edit(saleId, OWNER)).rejects.toThrow(/nothing was changed/);
    await expect(edit(saleId, OWNER, { lineChanges: [{ saleLineId: line!, quantity: 0 }] })).rejects.toThrow(/void the sale/);
    await expect(edit(saleId, OWNER, { lineChanges: [{ saleLineId: line!, quantity: 1 }], reason: 'x' })).rejects.toThrow(/say why/);
    await expect(edit(saleId, SUP, { lineChanges: [{ saleLineId: line!, quantity: 1 }], reason: '' })).rejects.toThrow(/say why/);
    await expect(edit(saleId, OWNER, { lineChanges: [{ saleLineId: line!, quantity: 5 }] })).rejects.toThrow(/pays the extra/);
    expect(voided(saleId)).toBe(0);

    const momo = await sale(3, 'MOMO_MTN');
    await expect(edit(momo, OWNER, { lineChanges: [{ saleLineId: lineIds(momo)[0]!, quantity: 1 }] }))
      .rejects.toThrow(/MoMo or bank/);
    expect(voided(momo)).toBe(0);
  });
});

describe("a cashier's edit", () => {
  const lineIds = (saleId: string) => getSaleWithLines(db, saleId).lines.map((l) => l.saleLineId);
  const edit = (saleId: string, workerId: string, extra: Partial<Parameters<typeof editSale>[1]> = {}) => editSale(db, {
    originalSaleId: saleId, lineChanges: [], addedLines: [], reason: 'Customer brought one back',
    workerId, workerName: workerId, deviceId: D, shopName: 'TEST', ...extra,
  });

  it('changes a quantity on their own sale: cash back from their drawer, on the owner\'s list', async () => {
    const saleId = await sale(3);
    const cash = getCurrentExpectedCash(db, shiftId);
    const r = await edit(saleId, W, { lineChanges: [{ saleLineId: lineIds(saleId)[0]!, quantity: 2 }] });
    expect(r).toMatchObject({ totalPesewas: 1600, deltaPesewas: -800, cashBackPesewas: 800 });
    expect(getCurrentExpectedCash(db, shiftId)).toBe(cash - 800);
    expect(listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' })).toMatchObject([
      { kind: 'SALE_EDIT', entityId: r.newSaleId, saleId, workerId: W, amountPesewas: -800, reason: 'Customer brought one back' },
    ]);
  });

  it('cannot change a price, add an item, skip the reason or edit another shift\'s sale', async () => {
    const saleId = await sale(3);
    const [line] = lineIds(saleId);
    const club = (db.prepare("SELECT id FROM products WHERE sku <> 'STAR-330' ORDER BY sku LIMIT 1").get() as { id: string }).id;
    await expect(edit(saleId, W, { lineChanges: [{ saleLineId: line!, quantity: 3, unitPricePesewas: 500 }] }))
      .rejects.toThrow(/quantities only, not prices/);
    await expect(edit(saleId, W, {
      addedLines: [{ productId: club, quantity: 1, unitPricePesewas: 2000 }],
      extraPayment: { method: 'CASH', cashGivenPesewas: 2000 },
    })).rejects.toThrow(/quantities only/);
    await expect(edit(saleId, W, { lineChanges: [{ saleLineId: line!, quantity: 1 }], reason: '' }))
      .rejects.toThrow(/say why/);
    // Same price sent back unchanged is fine (it's not a price change).
    const ok = await edit(saleId, W, { lineChanges: [{ saleLineId: line!, quantity: 2, unitPricePesewas: 800 }] });
    expect(ok.totalPesewas).toBe(1600);

    // A sale on someone else's shift: the supervisor's.
    const supShift = openShift(db, { workerId: SUP, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: D }).shiftId;
    const supSale = (await completeSale(db, {
      shiftId: supShift, workerId: SUP, workerName: 'Sup', locationId: L, channel: 'WALK_IN',
      lines: [{ productId: star, quantity: 2, unitPricePesewas: 800 }],
      paymentMethod: 'CASH', cashGivenPesewas: 1600, deviceId: D, shopName: 'TEST',
    })).saleId;
    await expect(edit(supSale, W, { lineChanges: [{ saleLineId: lineIds(supSale)[0]!, quantity: 1 }] }))
      .rejects.toThrow(/own open shift/);
    expect(voided(supSale)).toBe(0);
  });
});

describe('changing a price', () => {
  const ring = (workerId: string, unitPricePesewas: number, priceSet = true) => completeSale(db, {
    shiftId, workerId, workerName: workerId, locationId: L, channel: 'WALK_IN',
    lines: [{ productId: star, quantity: 2, unitPricePesewas, priceSet }],
    paymentMethod: 'CASH', cashGivenPesewas: 10000, deviceId: D, shopName: 'TEST',
  });

  it("a supervisor rings a line below the catalog price; it's charged, audited and listed", async () => {
    const r = await ring(SUP, 600);
    expect(r.totalPesewas).toBe(1200);
    const [line] = getSaleWithLines(db, r.saleId).lines;
    expect(line).toMatchObject({ unitPricePesewas: 600 });
    expect(db.prepare('SELECT list_price_pesewas AS n FROM sale_lines WHERE sale_id = ?').get(r.saleId)).toEqual({ n: 800 });
    const audit = db.prepare("SELECT after_value FROM audit_log WHERE action = 'SALE_PRICE_SET'").get() as { after_value: string };
    expect(JSON.parse(audit.after_value)).toMatchObject({
      differencePesewas: -400, lines: [{ productId: star, quantity: 2, listPricePesewas: 800, unitPricePesewas: 600 }],
    });
    expect(listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' })).toMatchObject([
      { kind: 'SALE_PRICE', entityId: r.saleId, saleId: r.saleId, workerId: SUP, amountPesewas: -400 },
    ]);
  });

  it('an owner can ring a price above the catalog, and it is not listed', async () => {
    const r = await ring(OWNER, 1000);
    expect(r.totalPesewas).toBe(2000);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SALE_PRICE_SET'").get()).toEqual({ n: 1 });
    expect(uncheckedDirectActionCount(db)).toBe(0);
  });

  it('a cashier cannot set a price, and without priceSet the catalog floor still holds', async () => {
    await expect(ring(W, 600)).rejects.toThrow(/only a supervisor, owner or founder can change a price/);
    await expect(ring(SUP, 600, false)).rejects.toThrow(/below the active catalog price/);
  });

  it('a price typed at the catalog price records nothing', async () => {
    await ring(SUP, 800);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SALE_PRICE_SET'").get()).toEqual({ n: 0 });
    expect(uncheckedDirectActionCount(db)).toBe(0);
  });

  it('an edit changes a line price and gives the difference back', async () => {
    const saleId = await sale(3);
    const lineId = getSaleWithLines(db, saleId).lines[0]!.saleLineId;
    const r = await editSale(db, {
      originalSaleId: saleId, lineChanges: [{ saleLineId: lineId, unitPricePesewas: 700 }], addedLines: [],
      reason: 'Agreed a lower price', workerId: SUP, workerName: 'Sup', deviceId: D, shopName: 'TEST',
    });
    expect(r).toMatchObject({ totalPesewas: 2100, deltaPesewas: -300, cashBackPesewas: 300 });
    expect(getSaleWithLines(db, r.newSaleId).lines[0]).toMatchObject({ quantity: 3, unitPricePesewas: 700 });
    const [listed] = listDirectActions(db, { actorWorkerId: OWNER, status: 'UNCHECKED' });
    expect(listed).toMatchObject({ kind: 'SALE_EDIT', amountPesewas: -300 });
    expect(listed!.summary).toMatch(/1 price\(s\) changed/);
    await expect(editSale(db, {
      originalSaleId: r.newSaleId, lineChanges: [{ saleLineId: getSaleWithLines(db, r.newSaleId).lines[0]!.saleLineId, unitPricePesewas: 700 }],
      addedLines: [], reason: 'Same again', workerId: SUP, workerName: 'Sup', deviceId: D, shopName: 'TEST',
    })).rejects.toThrow(/nothing was changed/);
  });
});
