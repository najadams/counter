// Cash an owner pays from a till or puts into it while a shift is open: the
// drawer follows the books, so an honest count closes with no difference.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { createFirstOwner } from '../src/main/services/setup';
import { computeAndCloseShift, openShift, submitClosingCount } from '../src/main/services/shifts';
import { getCurrentExpectedCash } from '../src/main/services/cashDrops';
import {
  createBusinessExpense, createLiabilityAgreement, disposeFixedAsset, listFinancialAccounts, payObligation,
  recordOwnerContribution, registerFixedAsset, startBooksForNewShop,
} from '../src/main/services/ledger';
import { getReportsOverview } from '../src/main/services/reports';
import { recordSupplierPayment } from '../src/main/services/supplierPaymentsAdmin';
import { listTillCash, supplierCashPlaces } from '../src/main/services/tillCash';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const L = 'loc-main-counter';
const D = 'test-device';
const CASHIER = 'dev-counter-1';
const SUP = { actorWorkerId: 'dev-supervisor-1', pin: '9999', deviceId: D };
const today = new Date().toISOString().slice(0, 10);

let db: ReturnType<typeof Database>;
let OWNER: { actorWorkerId: string; pin: string; deviceId: string };

const account = (name: string) => listFinancialAccounts(db, L).find((row) => row.name === name)!;
const balance = (name: string) => account(name).balancePesewas;

// Built once; each test gets its own copy.
let template: Buffer;
beforeAll(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
  db.prepare(
    `UPDATE workers SET deleted_at = '2026-01-01T00:00:00.000Z', deleted_reason = 'test', deleted_by = 'sys-system'
      WHERE role != 'SYSTEM'`,
  ).run();
  OWNER = {
    actorWorkerId: createFirstOwner(db, { fullName: 'Ama Owner', phone: '0244123456', pin: '4321', deviceId: D }).workerId,
    pin: '4321', deviceId: D,
  };
  db.prepare('UPDATE workers SET deleted_at = NULL, deleted_reason = NULL, deleted_by = NULL WHERE id IN (?, ?)')
    .run(CASHIER, SUP.actorWorkerId);
  template = db.serialize();
  db.close();
});
beforeEach(() => {
  db = new Database(template);
  db.pragma('foreign_keys = ON');
});
afterEach(() => db.close());

function startBooks(): string {
  startBooksForNewShop(db, {
    locationId: L, actorWorkerId: OWNER.actorWorkerId, deviceId: D,
    startingMoney: [
      { financialAccountId: account('Counter till').id, amountPesewas: 100_000 },
      { financialAccountId: account('Shop safe').id, amountPesewas: 50_000 },
    ],
  });
  return openShift(db, {
    workerId: CASHIER, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 100_000, deviceId: D,
  }).shiftId;
}
const close = (shiftId: string, counted: number) => {
  submitClosingCount(db, shiftId, counted, CASHIER, D);
  return computeAndCloseShift(db, shiftId, CASHIER, D);
};

const by = () => ({ actorWorkerId: OWNER.actorWorkerId, deviceId: D });
const open = (workerId = CASHIER) => openShift(db, {
  workerId, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 100_000, deviceId: D,
}).shiftId;
const supplierId = () => db.prepare('SELECT id FROM suppliers LIMIT 1').pluck().get() as string;
const paySupplier = (amountPesewas: number, extra: object = {}) => recordSupplierPayment(db, {
  supplierId: supplierId(), amountPesewas, paymentMethod: 'CASH', ...by(), ...extra,
});
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

/** The drawer, the books and the Overview must all say the same. */
function drawerHolds(shiftId: string, pesewas: number) {
  expect(getCurrentExpectedCash(db, shiftId)).toBe(pesewas);
  expect(balance('Counter till')).toBe(pesewas);
  const overview = getReportsOverview(db, { actorWorkerId: OWNER.actorWorkerId, fromDate: today, toDate: today, locationId: L });
  expect(overview.cashPosition.openTillExpectedPesewas).toBe(pesewas);
}

describe('each payment from an open till', () => {
  it('leaves the cashier with no difference at close, whatever was paid', () => {
    const shiftId = startBooks();
    const till = account('Counter till').id;

    paySupplier(7_000, { cashFromAccountId: till });
    drawerHolds(shiftId, 93_000);

    createBusinessExpense(db, { category: 'RENT', incurredDate: today, amountPesewas: 3_000, financialAccountId: till, ...by() });
    drawerHolds(shiftId, 90_000);

    createBusinessExpense(db, { category: 'UTILITIES', payee: 'ECG', incurredDate: today, dueDate: today, amountPesewas: 5_000, ...by() });
    drawerHolds(shiftId, 90_000);
    const bill = db.prepare("SELECT id FROM obligations WHERE creditor_name = 'ECG'").pluck().get() as string;
    payObligation(db, { obligationId: bill, financialAccountId: till, amountPesewas: 2_000, ...OWNER });
    payObligation(db, { obligationId: bill, financialAccountId: till, amountPesewas: 3_000, ...OWNER });
    drawerHolds(shiftId, 85_000);

    const { fixedAssetId } = registerFixedAsset(db, {
      name: 'Fan', assetClass: 'EQUIPMENT', acquiredDate: today, costPesewas: 10_000, sourceFinancialAccountId: till, ...by(),
    });
    drawerHolds(shiftId, 75_000);
    disposeFixedAsset(db, { fixedAssetId, disposedDate: today, proceedsPesewas: 4_000, receivingFinancialAccountId: till, ...OWNER });
    drawerHolds(shiftId, 79_000);

    recordOwnerContribution(db, { financialAccountId: till, amountPesewas: 20_000, ...OWNER });
    drawerHolds(shiftId, 99_000);
    createLiabilityAgreement(db, {
      kind: 'OWNER_LOAN', creditorName: 'Ama', originalPrincipalPesewas: 6_000, receivedFinancialAccountId: till,
      startDate: today, schedule: [{ dueDate: today, principalPesewas: 6_000 }], ...by(),
    });
    drawerHolds(shiftId, 105_000);

    expect(listTillCash(db, shiftId).reduce((sum, row) => sum + row.amountPesewas, 0)).toBe(5_000);
    expect(close(shiftId, 105_000).variancePesewas).toBe(0);
  });

  it('leaves the drawer alone when the money was not in it', () => {
    const shiftId = startBooks();
    paySupplier(7_000, { cashFromAccountId: account('Shop safe').id });
    expect(balance('Shop safe')).toBe(43_000);
    paySupplier(1_000, { paymentMethod: 'MOMO_MTN', paymentReference: 'tx' });
    drawerHolds(shiftId, 100_000);
    expect(listTillCash(db, shiftId)).toEqual([]);
  });

  it('leaves the drawer alone for a payment dated before the shift opened', () => {
    const shiftId = open();
    paySupplier(7_000, { cashFromShiftId: shiftId, paidAt: `${yesterday}T12:00:00.000Z` });
    expect(getCurrentExpectedCash(db, shiftId)).toBe(100_000);
  });

  it('refuses more cash than the drawer should hold, and saves nothing', () => {
    const shiftId = startBooks();
    expect(() => paySupplier(100_001, { cashFromAccountId: account('Counter till').id })).toThrow(/should only hold/);
    expect(db.prepare('SELECT COUNT(*) FROM supplier_payments').pluck().get()).toBe(0);
    drawerHolds(shiftId, 100_000);
  });

  it('only takes supplier cash from a till or a safe', () => {
    startBooks();
    expect(() => paySupplier(100, { cashFromAccountId: account('Primary bank').id })).toThrow(/Choose a till or a safe/);
    expect(() => paySupplier(100, { cashFromAccountId: account('On the way to the bank').id })).toThrow(/Choose a till or a safe/);
    expect(() => paySupplier(100, {
      paymentMethod: 'MOMO_MTN', paymentReference: 'x', cashFromAccountId: account('Counter till').id,
    })).toThrow(/Only a cash payment/);
  });

  it('cannot change what a closed shift was held to', () => {
    const shiftId = startBooks();
    close(shiftId, 100_000);
    paySupplier(7_000, { cashFromAccountId: account('Counter till').id });
    expect(listTillCash(db, shiftId)).toEqual([]);
    expect(balance('Counter till')).toBe(93_000);
  });
});

describe('before the books start', () => {
  it('uses the drawer the owner picks, and none when it came from elsewhere', () => {
    const first = open();
    const second = open(SUP.actorWorkerId);
    expect(supplierCashPlaces(db, L).map((place) => place.shiftId).sort()).toEqual([first, second].sort());
    paySupplier(7_000, { cashFromShiftId: second });
    paySupplier(5_000);
    expect(getCurrentExpectedCash(db, first)).toBe(100_000);
    expect(close(first, 100_000).variancePesewas).toBe(0);
    expect(getCurrentExpectedCash(db, second)).toBe(93_000);
  });

  it('takes a cost from the one open drawer, and refuses to guess between two', () => {
    const first = open();
    const cost = () => createBusinessExpense(db, {
      category: 'RENT', incurredDate: today, amountPesewas: 3_000, financialAccountId: account('Counter till').id, ...by(),
    });
    cost();
    expect(getCurrentExpectedCash(db, first)).toBe(97_000);
    open(SUP.actorWorkerId);
    expect(cost).toThrow(/More than one shift is open/);
  });
});

it('shows places by name once the books run, never the bank', () => {
  startBooks();
  const labels = supplierCashPlaces(db, L).map((place) => place.label);
  expect(labels[0]).toMatch(/^Counter till \(.+'s shift\)$/);
  expect(labels).toContain('Shop safe');
  expect(labels.join()).not.toMatch(/bank|MoMo/i);
});
