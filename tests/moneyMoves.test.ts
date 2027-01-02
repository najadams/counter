// Moving money between the till, safe, bank and MoMo: the cashier's drawer
// stays right, deposits wait for a second person, and nothing leaves the total.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { createFirstOwner } from '../src/main/services/setup';
import { computeAndCloseShift, openShift, submitClosingCount } from '../src/main/services/shifts';
import { getCurrentExpectedCash, recordCashDrop } from '../src/main/services/cashDrops';
import { listDirectActions } from '../src/main/services/directActions';
import {
  getFinancialDataQuality, listFinancialAccounts, reconcileFinancialAccount, startBooksForNewShop,
} from '../src/main/services/ledger';
import { getManagementBalanceSheet, getManagementCashflow } from '../src/main/services/managementReports';
import { getReportsOverview } from '../src/main/services/reports';
import {
  listMoneyOnTheWay, listMovesFromShift, moneyMovePlaces, moveMoney, settleMoneyOnTheWay,
} from '../src/main/services/moneyMoves';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const L = 'loc-main-counter';
const D = 'test-device';
const CASHIER = 'dev-counter-1';
const SUP = { actorWorkerId: 'dev-supervisor-1', pin: '9999', deviceId: D };
const SUP2 = { actorWorkerId: 'sup-2', pin: '9999', deviceId: D };
const today = new Date().toISOString().slice(0, 10);

let db: ReturnType<typeof Database>;
let OWNER: { actorWorkerId: string; pin: string; deviceId: string };

const account = (name: string) => listFinancialAccounts(db, L).find((row) => row.name === name)!;
const balance = (name: string) => account(name).balancePesewas;
const totalMoney = () => listFinancialAccounts(db, L).reduce((sum, row) => sum + row.balancePesewas, 0);
const position = () => getManagementBalanceSheet(db, { ...OWNER, locationId: L, asOfDate: today });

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
  db.exec(`CREATE TEMP TABLE w2 AS SELECT * FROM workers WHERE id = 'dev-supervisor-1';
           UPDATE w2 SET id = 'sup-2', full_name = 'Kojo Supervisor', phone = '+233200000099';
           INSERT INTO workers SELECT * FROM w2; DROP TABLE w2;`);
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
const move = (from: string, to: string, amountPesewas: number, extra: object = {}) => moveMoney(db, {
  fromFinancialAccountId: account(from).id, toFinancialAccountId: account(to).id, amountPesewas, ...OWNER, ...extra,
});
const close = (shiftId: string, counted: number) => {
  submitClosingCount(db, shiftId, counted, CASHIER, D);
  return computeAndCloseShift(db, shiftId, CASHIER, D);
};

describe('the cashier’s drawer', () => {
  it('stops expecting cash that was moved, so an honest count closes with no difference', () => {
    const shiftId = startBooks();
    move('Counter till', 'Primary bank', 80_000, { carriedBy: 'Ama' });
    move('Counter till', 'MTN MoMo', 5_000, { feePesewas: 50 });
    expect(getCurrentExpectedCash(db, shiftId)).toBe(14_950);
    expect(getReportsOverview(db, { actorWorkerId: OWNER.actorWorkerId, locationId: L })).toMatchObject({ cashPosition: { openTillExpectedPesewas: 14_950 } });
    expect(close(shiftId, 14_950)).toMatchObject({ expectedPesewas: 14_950, variancePesewas: 0 });
  });

  it('expects change brought into it from the safe', () => {
    const shiftId = startBooks();
    move('Shop safe', 'Counter till', 20_000);
    expect(close(shiftId, 120_000).variancePesewas).toBe(0);
  });

  it('is the limit, and a move before the shift opened leaves it alone', () => {
    const shiftId = startBooks();
    expect(() => move('Counter till', 'Shop safe', 100_001)).toThrow('Counter till only has GHS 1,000.00');
    expect(() => move('Shop safe', 'MTN MoMo', 50_000, { feePesewas: 1 })).toThrow('Shop safe only has');
    db.prepare("UPDATE shifts SET opened_at = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(shiftId);
    move('Counter till', 'Shop safe', 10_000);
    expect(getCurrentExpectedCash(db, shiftId)).toBe(100_000);
  });
});

describe('a deposit on the way to the bank', () => {
  it('stays in the shop’s total, and reaches the bank only when confirmed', () => {
    startBooks();
    const { transferId, status } = move('Counter till', 'Primary bank', 80_000, { ...SUP, carriedBy: 'Ama' });
    expect(status).toBe('ON_THE_WAY');
    expect([balance('Counter till'), balance('On the way to the bank'), balance('Primary bank')]).toEqual([20_000, 80_000, 0]);
    expect(totalMoney()).toBe(150_000);
    expect(listMoneyOnTheWay(db)).toMatchObject([{ id: transferId, toName: 'Primary bank', carriedBy: 'Ama', amountPesewas: 80_000 }]);
    const kept = position().keptAndFree!;
    expect(kept.cashAccounts).toContainEqual(expect.objectContaining({ label: 'On the way to the bank', note: 'Deposit not confirmed yet' }));

    settleMoneyOnTheWay(db, { transferId, outcome: 'DEPOSITED', reference: '00871', ...SUP2 });
    expect([balance('On the way to the bank'), balance('Primary bank')]).toEqual([0, 80_000]);
    expect(listMoneyOnTheWay(db)).toEqual([]);
    expect(position().equationDifferencePesewas).toBe(0);
    expect(() => settleMoneyOnTheWay(db, { transferId, outcome: 'DEPOSITED', ...OWNER })).toThrow('already settled');
  });

  it('cannot be confirmed by the supervisor who sent it, or without a slip number', () => {
    startBooks();
    const { transferId } = move('Counter till', 'Primary bank', 10_000, { ...SUP, carriedBy: 'Ama' });
    const settle = (by: typeof SUP, extra = {}) =>
      () => settleMoneyOnTheWay(db, { transferId, outcome: 'DEPOSITED', ...by, ...extra });
    expect(settle(SUP, { reference: '1' })).toThrow('Someone else');
    expect(settle(SUP2)).toThrow('deposit slip');
    expect(settle(SUP2, { reference: '1', arrivedPesewas: 9_000 })).toThrow('owner');
    expect(settle(OWNER, { arrivedPesewas: 9_000 })).toThrow('missing money');
    expect(settle(OWNER, { arrivedPesewas: 10_001 })).toThrow('up to');
    expect(listMoneyOnTheWay(db)).toHaveLength(1);
  });

  it('records what went missing as a loss, not as money the shop has', () => {
    startBooks();
    const { transferId } = move('Counter till', 'Primary bank', 10_000, { carriedBy: 'Ama' });
    const settled = settleMoneyOnTheWay(db, {
      transferId, outcome: 'DEPOSITED', arrivedPesewas: 9_000, notes: 'Short at the counter', ...OWNER,
    });
    expect(settled.missingPesewas).toBe(1_000);
    expect(totalMoney()).toBe(149_000);
    expect(position()).toMatchObject({ equationDifferencePesewas: 0, keptAndFree: { profitSinceCutoverPesewas: -1_000 } });
  });

  it('can come back to the open till, which expects it again', () => {
    const shiftId = startBooks();
    const { transferId } = move('Counter till', 'Primary bank', 10_000, { carriedBy: 'Ama' });
    settleMoneyOnTheWay(db, {
      transferId, outcome: 'RETURNED', returnedToFinancialAccountId: account('Counter till').id, ...OWNER,
    });
    expect(balance('Counter till')).toBe(100_000);
    expect(close(shiftId, 100_000).variancePesewas).toBe(0);
  });

  it('is skipped when the owner has already paid it in', () => {
    startBooks();
    expect(move('Shop safe', 'Primary bank', 10_000, { alreadyInBank: true, reference: '9' }).status).toBe('DONE');
    expect(balance('Primary bank')).toBe(10_000);
  });
});

describe('who may move money', () => {
  it('lets a supervisor move till cash to the safe or bank only, and tells the owner', () => {
    startBooks();
    move('Counter till', 'Shop safe', 1_000, { ...SUP, notes: 'Too much in the drawer' });
    expect(() => move('Counter till', 'MTN MoMo', 1_000, SUP)).toThrow('owner has to do the rest');
    expect(() => move('Shop safe', 'Primary bank', 1_000, { ...SUP, carriedBy: 'Ama' })).toThrow('owner has to do the rest');
    expect(() => move('Counter till', 'Primary bank', 1_000, { ...SUP, alreadyInBank: true })).toThrow('Only an owner');
    expect(() => move('Counter till', 'Shop safe', 1_000, { actorWorkerId: CASHIER, pin: '1234' })).toThrow('supervisor or owner');
    expect(() => move('Counter till', 'Shop safe', 1_000, { ...SUP, pin: '0000' })).toThrow('Wrong PIN');
    expect(listDirectActions(db, { actorWorkerId: OWNER.actorWorkerId, status: 'UNCHECKED' }))
      .toMatchObject([{ kind: 'CASH_MOVED', amountPesewas: 1_000, reason: 'Too much in the drawer' }]);
  });

  it('refuses dates outside the books', () => {
    startBooks();
    expect(() => move('Shop safe', 'MTN MoMo', 100, { occurredAt: '2020-01-01T12:00:00.000Z' })).toThrow('before');
    expect(() => move('Shop safe', 'MTN MoMo', 100, { occurredAt: '2999-01-01T12:00:00.000Z' })).toThrow('future');
  });

  it('needs the books started; before that cash still leaves as a plain drop', () => {
    const shiftId = openShift(db, { workerId: CASHIER, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5_000, deviceId: D }).shiftId;
    expect(moneyMovePlaces(db, { shiftId })).toEqual({ booksStarted: false, till: null, safes: [], banks: [] });
    expect(() => move('Counter till', 'Shop safe', 100)).toThrow("Start the shop's books first");
    recordCashDrop(db, {
      shiftId, workerId: CASHIER, amountPesewas: 1_000, recipient: 'Bank deposit',
      supervisorWorkerId: SUP.actorWorkerId, supervisorPin: SUP.pin, deviceId: D,
    });
    expect(getCurrentExpectedCash(db, shiftId)).toBe(4_000);
  });
});

describe('the records', () => {
  it('counts a charge as a cost but the move itself as neither income nor cost', () => {
    startBooks();
    move('Shop safe', 'MTN MoMo', 30_000, { feePesewas: 300 });
    expect(balance('MTN MoMo')).toBe(30_000);
    expect(position().keptAndFree!.profitSinceCutoverPesewas).toBe(-300);
    const cash = getManagementCashflow(db, { ...OWNER, locationId: L, fromDate: today, toDate: today });
    expect(cash.operatingPesewas).toBe(-300);
    expect(cash.reconciliationDifferencePesewas).toBe(0);
  });

  it('offers real places only, and never asks anyone to count money on the way', () => {
    const shiftId = startBooks();
    const { transferId } = move('Counter till', 'Primary bank', 10_000, { carriedBy: 'Ama' });
    const places = moneyMovePlaces(db, { shiftId });
    expect([places.till?.name, places.safes.map((p) => p.name), places.banks.map((p) => p.name)])
      .toEqual(['Counter till', ['Shop safe'], ['Primary bank']]);
    expect(listMovesFromShift(db, shiftId)).toMatchObject([{ id: transferId, status: 'ON_THE_WAY' }]);
    expect(getFinancialDataQuality(db, { locationId: L }).issues.map((i) => i.message).join()).not.toContain('On the way');
    expect(() => reconcileFinancialAccount(db, {
      financialAccountId: account('On the way to the bank').id, observedPesewas: 0, ...OWNER,
    })).toThrow('confirming the deposit');
    expect(() => db.prepare('UPDATE account_transfers SET amount_pesewas = 1 WHERE id = ?').run(transferId)).toThrow('settled once');
  });
});
