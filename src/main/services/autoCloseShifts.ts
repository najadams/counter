// Closing forgotten shifts by themselves (Settings → Shop → Shifts).
//
// Off unless an owner turns it on and sets the shop's closing time. A shift
// still open once that time has passed is closed, but only when its worker has
// done nothing on the till for half an hour, so nobody is cut off mid-sale.
//
// Nobody counted the drawer, and this never pretends otherwise: the shift is
// marked closed_uncounted, left out of the cash-difference reports, and put on
// the owner's Staff actions list with the cash that should be there. If the
// worker had already typed their count, that count is used as normal.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { SYSTEM_WORKER_ID } from '../../shared/lib/constants.js';
import { computeAndCloseShift } from './shifts.js';

export interface ShiftSettings {
  autoCloseEnabled: boolean;
  /** Local closing time, 24-hour "HH:MM". */
  autoCloseTime: string;
}

const ENABLED_KEY = 'shift_auto_close';
const TIME_KEY = 'shift_auto_close_time';
const DEFAULT_TIME = '22:00';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const IDLE_MS = 30 * 60 * 1000;
const CHECK_EVERY_MS = 5 * 60 * 1000;

export function getShiftSettings(db: DB): ShiftSettings {
  const get = db.prepare('SELECT value FROM device_config WHERE key = ?').pluck();
  const time = get.get(TIME_KEY) as string | undefined;
  return {
    autoCloseEnabled: get.get(ENABLED_KEY) === '1',
    autoCloseTime: time && TIME_RE.test(time) ? time : DEFAULT_TIME,
  };
}

export function setShiftSettings(db: DB, settings: ShiftSettings): ShiftSettings {
  if (typeof settings.autoCloseEnabled !== 'boolean') throw new Error('autoCloseEnabled must be true or false');
  if (!TIME_RE.test(settings.autoCloseTime)) throw new Error('Closing time must look like 22:00.');
  const upsert = db.prepare(
    `INSERT INTO device_config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                    set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  );
  db.transaction(() => {
    upsert.run(ENABLED_KEY, settings.autoCloseEnabled ? '1' : '0');
    upsert.run(TIME_KEY, settings.autoCloseTime);
  })();
  return getShiftSettings(db);
}

/** The first closing time after a shift opened, in the shop's local time. A
 *  shift opened after closing time runs until the next day's. */
export function closingTimeAfter(openedAt: Date, time: string): Date {
  const [h, m] = time.split(':').map(Number) as [number, number];
  const at = new Date(openedAt);
  at.setHours(h, m, 0, 0);
  if (at <= openedAt) at.setDate(at.getDate() + 1);
  return at;
}

/** When this worker's most recent shift closed without a count, else null. */
export function lastUncountedClose(db: DB, workerId: string): string | null {
  const row = db.prepare(
    `SELECT closed_at AS closedAt, closed_uncounted AS uncounted FROM shifts
      WHERE worker_id = ? ORDER BY opened_at DESC LIMIT 1`,
  ).get(workerId) as { closedAt: string | null; uncounted: number } | undefined;
  return row?.uncounted === 1 ? row.closedAt : null;
}

/** Close every shift that is due. One that can't close yet (a void is waiting
 *  for approval) is left for the next check. Returns the shifts closed. */
export function closeDueShifts(db: DB, deps: {
  deviceId: string; now?: Date; log?: (msg: string) => void;
}): string[] {
  const settings = getShiftSettings(db);
  if (!settings.autoCloseEnabled) return [];
  const now = deps.now ?? new Date();
  const idleSince = new Date(now.getTime() - IDLE_MS).toISOString();
  const open = db.prepare(
    `SELECT s.id, s.worker_id AS workerId, s.location_id AS locationId, s.opened_at AS openedAt
       FROM shifts s
      WHERE s.closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.worker_id = s.worker_id AND a.created_at > ?)`,
  ).all(idleSince) as Array<{ id: string; workerId: string; locationId: string; openedAt: string }>;

  const closed: string[] = [];
  for (const s of open) {
    if (now < closingTimeAfter(new Date(s.openedAt), settings.autoCloseTime)) continue;
    try {
      db.transaction(() => {
        const r = computeAndCloseShift(db, s.id, SYSTEM_WORKER_ID, deps.deviceId, { allowUncounted: true });
        if (!r.uncounted) return;
        db.prepare(
          `INSERT INTO senior_direct_actions
             (id, kind, entity_id, worker_id, location_id, summary, amount_pesewas, device_id)
           VALUES (?, 'SHIFT_AUTO_CLOSED', ?, ?, ?, ?, ?, ?)`,
        ).run(
          `sda-${uuidv4()}`, s.id, s.workerId, s.locationId,
          'Shift was left open and closed by itself. The cash was not counted.',
          r.expectedPesewas, deps.deviceId,
        );
      })();
      closed.push(s.id);
      deps.log?.(`[shifts] closed ${s.id} at closing time (${settings.autoCloseTime})`);
    } catch (err) {
      deps.log?.(`[shifts] could not close ${s.id} yet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return closed;
}

export function startAutoCloseShifts(deps: {
  db: DB; deviceId: string; log?: (msg: string) => void; onClosed?: () => void;
}): { stop(): void } {
  const tick = () => {
    try {
      if (closeDueShifts(deps.db, deps).length > 0) deps.onClosed?.();
    } catch (err) {
      deps.log?.(`[shifts] automatic close failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  tick();
  const timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
