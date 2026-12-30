// A shift left open closes by itself at closing time, and is never passed off
// as counted.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { computeAndCloseShift, getOpenShift, openShift, submitClosingCount } from '../src/main/services/shifts';
import {
  closeDueShifts, closingTimeAfter, getShiftSettings, lastUncountedClose, setShiftSettings,
} from '../src/main/services/autoCloseShifts';
import { uncheckedDirectActionCount } from '../src/main/services/directActions';
import { getGraphsReport } from '../src/main/services/reports';
import { generateDailySummary } from '../src/main/services/dailySummaries';

const W = 'dev-counter-1';
const L = 'loc-main-counter';
const D = 'test-device';
let db: ReturnType<typeof Database>;
let shiftId: string;

/** The shift opened at 08:00 today; its audit trail is as old. */
const at = (h: number, m = 0, dayOffset = 0) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d; };
const close = (now: Date) => closeDueShifts(db, { deviceId: D, now });
const activity = (when: Date) => db.prepare(
  `INSERT INTO audit_log (id, worker_id, action, entity_type, entity_id, device_id, created_at)
   VALUES (?, ?, 'SALE_COMPLETED', 'sales', 's', ?, ?)`).run(`a-${when.getTime()}`, W, D, when.toISOString());

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, path.resolve('migrations'));
  runSeed(db, { includeDevFixtures: true });
  shiftId = openShift(db, { workerId: W, locationId: L, shiftType: 'COUNTER', openingCashPesewas: 5000, deviceId: D }).shiftId;
  // Backdate the whole trail so "now" can be any time today.
  db.exec('DROP TRIGGER IF EXISTS trg_audit_log_no_update');
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit_log'").pluck().all() as string[]) db.exec(`DROP TRIGGER ${t}`);
  db.prepare('UPDATE audit_log SET created_at = ?').run(at(8, 0, -1).toISOString());
  db.prepare('UPDATE shifts SET opened_at = ? WHERE id = ?').run(at(8, 0, -1).toISOString(), shiftId);
});
afterEach(() => db.close());

describe('automatic shift close', () => {
  it('is off until an owner turns it on', () => {
    expect(getShiftSettings(db)).toEqual({ autoCloseEnabled: false, autoCloseTime: '22:00' });
    expect(close(at(23))).toEqual([]);
    expect(() => setShiftSettings(db, { autoCloseEnabled: true, autoCloseTime: '25:00' })).toThrow(/Closing time/);
  });

  it('waits for closing time, and for half an hour with nothing done', () => {
    setShiftSettings(db, { autoCloseEnabled: true, autoCloseTime: '22:00' });
    expect(close(at(21, 59, -1))).toEqual([]);
    activity(at(22, 10, -1));
    expect(close(at(22, 30, -1))).toEqual([]);
    expect(close(at(22, 41, -1))).toEqual([shiftId]);
    expect(getOpenShift(db, W)).toBeNull();
  });

  it('a shift opened after closing time runs until the next one', () => {
    expect(closingTimeAfter(at(23, 15), '22:00')).toEqual(at(22, 0, 1));
    expect(closingTimeAfter(at(8), '22:00')).toEqual(at(22));
  });

  it('records the cash as not counted and tells the owner', () => {
    setShiftSettings(db, { autoCloseEnabled: true, autoCloseTime: '22:00' });
    close(at(23, 0, -1));
    expect(db.prepare('SELECT closed_uncounted AS u, closing_cash_expected_pesewas AS e FROM shifts WHERE id = ?').get(shiftId)).toEqual({ u: 1, e: 5000 });
    expect(db.prepare("SELECT COUNT(*) FROM cash_counts WHERE count_type = 'SHIFT_CLOSE'").pluck().get()).toBe(0);
    const audit = JSON.parse(db.prepare("SELECT after_value FROM audit_log WHERE action = 'SHIFT_CLOSED_UNCOUNTED'").pluck().get() as string);
    expect(audit).toMatchObject({ countedPesewas: null, variancePesewas: null, expectedPesewas: 5000 });
    expect(uncheckedDirectActionCount(db)).toBe(1);
    expect(db.prepare('SELECT kind, amount_pesewas AS a, worker_id AS w FROM senior_direct_actions').get()).toEqual({ kind: 'SHIFT_AUTO_CLOSED', a: 5000, w: W });
    expect(lastUncountedClose(db, W)).toBeTruthy();
  });

  it('stays out of the cash-difference report and is labelled in the daily summary', () => {
    setShiftSettings(db, { autoCloseEnabled: true, autoCloseTime: '22:00' });
    close(at(23, 0, -1));
    const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(getGraphsReport(db, { fromDate: day(at(0, 0, -2)), toDate: day(at(0, 0, 1)), locationId: L, actorWorkerId: 'dev-supervisor-1' } as never).cashVarianceByWorker).toEqual([]);
    const summary = generateDailySummary(db, { date: new Date().toISOString().slice(0, 10), locationId: L, workerId: 'dev-supervisor-1', deviceId: D } as never);
    expect(summary.shiftSummaries).toEqual([expect.objectContaining({ shiftId, cashVariancePesewas: null, cashNotCounted: true })]);
  });

  it('uses the count if the worker had already typed it', () => {
    setShiftSettings(db, { autoCloseEnabled: true, autoCloseTime: '22:00' });
    submitClosingCount(db, shiftId, 4800, W, D);
    close(at(23, 0, -1));
    expect(db.prepare('SELECT closed_uncounted AS u, cash_variance_pesewas AS v FROM shifts WHERE id = ?').get(shiftId)).toEqual({ u: 0, v: -200 });
    expect(lastUncountedClose(db, W)).toBeNull();
    expect(uncheckedDirectActionCount(db)).toBe(0);
  });

  it('a person still cannot close without counting', () => {
    expect(() => computeAndCloseShift(db, shiftId, W, D)).toThrow(/closing count not yet submitted/);
  });

  it('migration 0061 keeps the staff actions already on the list', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counter-before-61-'));
    const old = new Database(':memory:');
    try {
      for (const f of fs.readdirSync('migrations')) if (f.endsWith('.sql') && f < '0061') fs.copyFileSync(path.join('migrations', f), path.join(dir, f));
      old.pragma('foreign_keys = ON');
      runMigrations(old, dir);
      runSeed(old, { includeDevFixtures: true });
      old.prepare(`INSERT INTO senior_direct_actions (id, kind, entity_id, worker_id, location_id, summary, amount_pesewas, device_id, checked_by, checked_at)
        VALUES ('a', 'SALE_VOID', 'x', ?, ?, 'Voided', 700, 'd', ?, '2026-12-01'), ('b', 'STOCK_RECEIPT', 'y', ?, ?, 'Received', 900, 'd', NULL, NULL)`).run(W, L, W, W, L);
      const before = old.prepare('SELECT * FROM senior_direct_actions ORDER BY id').all();
      runMigrations(old, path.resolve('migrations'));
      expect(old.prepare('SELECT * FROM senior_direct_actions ORDER BY id').all()).toEqual(before);
      expect(() => old.prepare("DELETE FROM senior_direct_actions WHERE id = 'a'").run()).toThrow(/cannot be deleted/);
      expect(() => old.prepare("UPDATE senior_direct_actions SET amount_pesewas = 1 WHERE id = 'b'").run()).toThrow(/immutable/);
    } finally { old.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
