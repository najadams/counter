// Money owed to us: promises that settle themselves, who to chase today, and
// WhatsApp/SMS reminders. debtPromises.ts + debtCollection.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { openShift } from '../src/main/services/shifts';
import { completeSale } from '../src/main/services/sales';
import { recordCustomerPayment } from '../src/main/services/customerCredit';
import {
  buildReminder, chaseReason, DEFAULT_REMINDER_TEMPLATE, getReminderTemplate, listDebtChaseList,
  recordDebtFollowUp, recordReminderSent, reminderUrls, renderReminder, setReminderTemplate,
} from '../src/main/services/debtCollection';
import { expireBrokenPromises } from '../src/main/services/debtPromises';
import { _resetPrinter, _setPrinter } from '../src/main/printer/printer';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const W = 'dev-counter-1';
const OWNER = 'dev-supervisor-1'; // the role check is in the IPC handler
const SUP = 'dev-supervisor-1';
const L = 'loc-main-counter';
const D = 'test-device';
const ESI = 'cust-esi';
const KOJO = 'cust-kojo';

let db: ReturnType<typeof Database>;
let shiftId = '';

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

function addCustomer(id: string, name: string, phone: string) {
  db.prepare(
    `INSERT INTO customers (id, display_name, phone, customer_type, credit_limit_pesewas,
       credit_terms_days, created_by, updated_by, device_id)
     VALUES (?, ?, ?, 'WHOLESALE', 1000000, 7, ?, ?, ?)`,
  ).run(id, name, phone, W, W, D);
}

/** A credit sale of `pesewas`, due `dueOffset` days from today (negative = overdue). */
async function owe(customerId: string, pesewas: number, dueOffset: number): Promise<string> {
  const p = db.prepare("SELECT id FROM products WHERE sku = 'STAR-330'").get() as { id: string };
  const r = await completeSale(db, {
    shiftId, workerId: W, workerName: 'Ama', locationId: L, channel: 'WALK_IN',
    lines: [{ productId: p.id, quantity: pesewas / 1000, unitPricePesewas: 1000 }],
    paymentMethod: 'CREDIT', customerId, deviceId: D, shopName: 'TEST',
  });
  db.prepare('UPDATE sales SET credit_due_date = ? WHERE id = ?').run(day(dueOffset), r.saleId);
  return r.saleId;
}

function promise(customerId: string, amount: number, dueOffset: number, saleId: string | null = null) {
  return recordDebtFollowUp(db, {
    customerId, saleId, contactMethod: 'CALL', outcome: 'PROMISED_TO_PAY',
    promisedAmountPesewas: amount, promiseDueDate: day(dueOffset), workerId: W, deviceId: D,
  }).promiseId!;
}

function pay(customerId: string, amount: number) {
  return recordCustomerPayment(db, { customerId, amountPesewas: amount, paymentMethod: 'CASH', workerId: W, deviceId: D });
}

function promiseRow(id: string) {
  return db.prepare('SELECT status, fulfilled_payment_id AS paidBy FROM customer_payment_promises WHERE id = ?')
    .get(id) as { status: string; paidBy: string | null };
}

function saleStatus(id: string) {
  return (db.prepare('SELECT debt_status AS s FROM sales WHERE id = ?').get(id) as { s: string }).s;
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
        VALUES (?, ?, ?, 500, 'RECEIVED_FROM_SUPPLIER', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`sm-${p.id}`, p.id, L, SUP, p.cost_price_pesewas, 500 * p.cost_price_pesewas, SUP, W, W, D);
  }
  shiftId = openShift(db, { workerId: W, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  addCustomer(ESI, 'Auntie Esi', '+233244000001');
  addCustomer(KOJO, 'Kojo Bar', '+233244000002');
  db.prepare(`INSERT INTO device_config (key, value) VALUES ('shop_name', 'Osu Drinks')
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  _setPrinter({ async print() { return { ok: true } as const; } });
});

afterEach(() => { _resetPrinter(); db.close(); });

describe('promises settle themselves', () => {
  it('a payment of the promised amount keeps the promise and releases its sale', async () => {
    const sale = await owe(ESI, 20_000, -10);
    const id = promise(ESI, 10_000, 3, sale);
    expect(saleStatus(sale)).toBe('PROMISED');
    const p = pay(ESI, 10_000);
    expect(promiseRow(id)).toEqual({ status: 'KEPT', paidBy: p.paymentId });
    expect(saleStatus(sale)).toBe('CURRENT');
  });

  it('a part payment leaves the promise open; a second payment that reaches it keeps it', async () => {
    await owe(ESI, 20_000, -10);
    const id = promise(ESI, 10_000, 3);
    pay(ESI, 4_000);
    expect(promiseRow(id).status).toBe('OPEN');
    const p = pay(ESI, 6_000);
    expect(promiseRow(id)).toEqual({ status: 'KEPT', paidBy: p.paymentId });
  });

  it('paying off everything keeps a promise even if it was for more', async () => {
    await owe(ESI, 5_000, -10);
    const id = promise(ESI, 8_000, 3);
    pay(ESI, 5_000);
    expect(promiseRow(id).status).toBe('KEPT');
  });

  it("another customer's payment doesn't touch the promise", async () => {
    await owe(ESI, 5_000, -10);
    await owe(KOJO, 5_000, -10);
    const id = promise(ESI, 5_000, 3);
    pay(KOJO, 5_000);
    expect(promiseRow(id).status).toBe('OPEN');
  });

  it('a promise past its date is broken and its sale shows overdue again; running again changes nothing', async () => {
    const sale = await owe(ESI, 10_000, -10);
    const late = promise(ESI, 10_000, -1, sale);
    const today = promise(ESI, 5_000, 0);
    expect(expireBrokenPromises(db, D)).toEqual([late]);
    expect(promiseRow(late).status).toBe('BROKEN');
    expect(promiseRow(today).status).toBe('OPEN');
    expect(saleStatus(sale)).toBe('CURRENT');
    const audit = db.prepare(`SELECT worker_id AS w FROM audit_log WHERE action = 'PAYMENT_PROMISE_BROKEN' AND entity_id = ?`).all(late);
    expect(audit).toEqual([{ w: 'sys-system' }]);
    expect(expireBrokenPromises(db, D)).toEqual([]);
  });

  it('a sale stays PROMISED while another open promise still covers it', async () => {
    const sale = await owe(ESI, 10_000, -10);
    promise(ESI, 5_000, -1, sale);
    promise(ESI, 5_000, 4, sale);
    expireBrokenPromises(db, D);
    expect(saleStatus(sale)).toBe('PROMISED');
  });
});

describe('who to chase today', () => {
  it('chaseReason: promise due, follow-up due, overdue, waiting, not due', () => {
    const t = '2026-12-16';
    const base = { oldestDaysOverdue: 5, promiseDueDate: null, nextFollowUpAt: null, lastFollowUpAt: null };
    expect(chaseReason({ ...base, promiseDueDate: t }, t)).toBe('PROMISE_DUE');
    expect(chaseReason({ ...base, nextFollowUpAt: '2026-12-15', lastFollowUpAt: '2026-12-10T09:00:00Z' }, t)).toBe('FOLLOW_UP_DUE');
    expect(chaseReason(base, t)).toBe('OVERDUE');
    expect(chaseReason({ ...base, promiseDueDate: '2026-12-20' }, t)).toBe('WAITING');
    expect(chaseReason({ ...base, nextFollowUpAt: '2026-12-18' }, t)).toBe('WAITING');
    expect(chaseReason({ ...base, lastFollowUpAt: '2026-12-16T08:00:00Z' }, t)).toBe('WAITING');
    expect(chaseReason({ ...base, oldestDaysOverdue: null }, t)).toBe('NOT_DUE');
    expect(chaseReason({ ...base, oldestDaysOverdue: null, nextFollowUpAt: t, lastFollowUpAt: '2026-12-01T00:00:00Z' }, t)).toBe('FOLLOW_UP_DUE');
  });

  it('groups by customer, puts promises due today first, and counts', async () => {
    await owe(ESI, 30_000, -40);
    await owe(ESI, 10_000, -5);
    await owe(KOJO, 5_000, -2);
    promise(KOJO, 5_000, 0);
    const list = listDebtChaseList(db, D);
    expect(list.rows.map((r) => [r.customerName, r.reason])).toEqual([
      ['Kojo Bar', 'PROMISE_DUE'],
      ['Auntie Esi', 'OVERDUE'],
    ]);
    const esi = list.rows[1]!;
    expect(esi.owedPesewas).toBe(40_000);
    expect(esi.overduePesewas).toBe(40_000);
    expect(esi.openSales).toBe(2);
    expect(esi.oldestDaysOverdue).toBe(40);
    expect(list.counts).toEqual({
      chaseToday: 2, chaseTodayPesewas: 45_000, promisesDueToday: 1, overdue: 2, promised: 1, owing: 2,
    });
  });

  it('a customer drops off today\'s list once reminded, and the next follow-up is in three days', async () => {
    await owe(ESI, 10_000, -5);
    const sent = recordReminderSent(db, { customerId: ESI, channel: 'WHATSAPP', workerId: W, deviceId: D });
    expect(sent.nextFollowUpAt).toBe(day(3));
    expect(sent.url.startsWith('https://wa.me/233244000001?text=')).toBe(true);
    const row = listDebtChaseList(db, D).rows[0]!;
    expect(row.reason).toBe('WAITING');
    expect(row.lastFollowUpOutcome).toBe('REMINDER_SENT');
    expect(row.nextFollowUpAt).toBe(day(3));
    const f = db.prepare(`SELECT contact_method AS m, outcome AS o, notes FROM customer_debt_followups WHERE id = ?`)
      .get(sent.followupId) as { m: string; o: string; notes: string };
    expect([f.m, f.o]).toEqual(['WHATSAPP', 'REMINDER_SENT']);
    expect(f.notes).toContain('Auntie Esi');
  });

  it('a customer who is not yet due and has no follow-up is listed but not chased', async () => {
    await owe(ESI, 10_000, 5);
    const list = listDebtChaseList(db, D);
    expect(list.rows[0]!.reason).toBe('NOT_DUE');
    expect(list.counts.chaseToday).toBe(0);
    expect(list.counts.owing).toBe(1);
  });

  it('loading the list breaks promises that lapsed', async () => {
    await owe(ESI, 10_000, -5);
    const id = promise(ESI, 10_000, -2);
    expect(listDebtChaseList(db, D).rows[0]!.openPromise).toBeNull();
    expect(promiseRow(id).status).toBe('BROKEN');
  });
});

describe('reminders', () => {
  it('fills in the template', () => {
    const m = renderReminder(DEFAULT_REMINDER_TEMPLATE, {
      name: 'Auntie Esi', shop: 'Osu Drinks', owedPesewas: 124_050, oldestDaysOverdue: 12, payBy: '2026-12-19',
    });
    expect(m).toBe('Hello Auntie Esi, this is Osu Drinks. Your balance with us is GHS 1,240.50 (12 days overdue). Please pay by Sat 19 Dec. Thank you.');
    expect(renderReminder('{overdue} {unknown}', { name: '', shop: '', owedPesewas: 0, oldestDaysOverdue: null, payBy: '2026-12-19' }))
      .toBe('not yet due {unknown}');
  });

  it('builds wa.me and sms: links from the stored number only', () => {
    const u = reminderUrls('+233244000001', 'Pay & thanks');
    expect(u.whatsappUrl).toBe('https://wa.me/233244000001?text=Pay%20%26%20thanks');
    expect(u.smsUrl).toBe('sms:+233244000001?body=Pay%20%26%20thanks');
    expect(() => reminderUrls('12345', 'x')).toThrow(/phone number/);
  });

  it('asks to pay by the open promise date, else in three days; refuses a customer who owes nothing', async () => {
    await owe(ESI, 10_000, -5);
    expect(buildReminder(db, ESI).payBy).toBe(day(3));
    promise(ESI, 10_000, 6);
    expect(buildReminder(db, ESI).payBy).toBe(day(6));
    expect(() => buildReminder(db, KOJO)).toThrow(/owes nothing/);
  });

  it('the owner can change the message and go back to the standard one; both are audited', () => {
    expect(getReminderTemplate(db)).toBe(DEFAULT_REMINDER_TEMPLATE);
    setReminderTemplate(db, { template: 'Hi {name}, please pay GHS {owed}.', workerId: OWNER, deviceId: D });
    expect(getReminderTemplate(db)).toBe('Hi {name}, please pay GHS {owed}.');
    setReminderTemplate(db, { template: null, workerId: OWNER, deviceId: D });
    expect(getReminderTemplate(db)).toBe(DEFAULT_REMINDER_TEMPLATE);
    expect(() => setReminderTemplate(db, { template: 'x'.repeat(501), workerId: OWNER, deviceId: D })).toThrow(/500/);
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DEBT_REMINDER_TEMPLATE_CHANGED'`).get() as { n: number }).n;
    expect(n).toBe(2);
  });
});
