// Automatic updates: a newer version downloads in the background and installs
// only when no shift is open, so a till never restarts under a cashier. The
// owner's switch stops it; a Mac or dev run never tries.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { computeAndCloseShift, openShift, submitClosingCount } from '../src/main/services/shifts';
import { AutoUpdater, anyShiftOpen, autoUpdateEnabled, type Updater } from '../src/main/services/autoUpdate';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
let db: ReturnType<typeof Database>;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
});
afterEach(() => db.close());

class FakeUpdater implements Updater {
  autoDownload = false;
  autoInstallOnAppQuit = true;
  allowDowngrade = true;
  allowPrerelease = true;
  checks = 0;
  installs: Array<[boolean | undefined, boolean | undefined]> = [];
  private handlers = new Map<string, Array<(arg?: never) => void>>();
  on(event: string, fn: (arg?: never) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
    return this;
  }
  emit(event: string, arg?: unknown) {
    for (const fn of this.handlers.get(event) ?? []) fn(arg as never);
  }
  async checkForUpdates() {
    this.checks++;
    return null;
  }
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
    this.installs.push([isSilent, isForceRunAfter]);
  }
}

function setup(opts: { unsupportedReason?: string | null } = {}) {
  const updater = new FakeUpdater();
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const au = new AutoUpdater({
    db, deviceId: 'test-device', updater, unsupportedReason: opts.unsupportedReason ?? null,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  au.start();
  return { au, updater, timers };
}

const openCounterShift = () =>
  openShift(db, { workerId: 'dev-counter-1', locationId: 'loc-main-counter', shiftType: 'COUNTER', openingCashPesewas: 0, deviceId: 'test-device' });

const audits = (action: string) =>
  db.prepare('SELECT worker_id, after_value FROM audit_log WHERE action = ?').all(action) as Array<{ worker_id: string; after_value: string }>;

describe('automatic updates', () => {
  it('downloads quietly, never installs on an ordinary quit, and never goes backwards', () => {
    const { updater, timers } = setup();
    expect(updater.autoDownload).toBe(true);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.allowPrerelease).toBe(false);
    // First check a minute after start, then the install watch.
    expect(timers.map((t) => t.ms)).toEqual([60_000, 300_000]);
    timers[0]!.fn();
    expect(updater.checks).toBe(1);
  });

  it('installs a downloaded update straight away when no shift is open', () => {
    const { au, updater } = setup();
    updater.emit('update-available', { version: '0.4.7' });
    expect(au.state()).toMatchObject({ status: 'DOWNLOADING', version: '0.4.7' });
    updater.emit('download-progress', { percent: 42.4 });
    expect(au.state().percent).toBe(42);
    updater.emit('update-downloaded', { version: '0.4.7' });
    expect(updater.installs).toEqual([[true, true]]);
    expect(au.state().status).toBe('INSTALLING');
    expect(audits('UPDATE_DOWNLOADED')).toHaveLength(1);
    expect(JSON.parse(audits('UPDATE_INSTALLING')[0]!.after_value)).toEqual({ version: '0.4.7', trigger: 'NO_SHIFT_OPEN' });
  });

  it('waits while any shift is open, and installs once the last one closes', () => {
    const { au, updater, timers } = setup();
    const { shiftId } = openCounterShift();
    expect(anyShiftOpen(db)).toBe(true);
    updater.emit('update-downloaded', { version: '0.4.7' });
    expect(updater.installs).toEqual([]);
    expect(au.state().status).toBe('READY');

    // The install watch fires every 5 minutes; still open, still waiting.
    timers[1]!.fn();
    expect(updater.installs).toEqual([]);

    submitClosingCount(db, shiftId, 0, 'dev-counter-1', 'test-device');
    computeAndCloseShift(db, shiftId, 'dev-counter-1', 'test-device');
    expect(anyShiftOpen(db)).toBe(false);
    timers.at(-1)!.fn();
    expect(updater.installs).toEqual([[true, true]]);
  });

  it("the owner's Install now refuses while a shift is open", () => {
    const { au, updater } = setup();
    openCounterShift();
    expect(() => au.installNow('dev-supervisor-1')).toThrow(/No update has been downloaded/);
    updater.emit('update-downloaded', { version: '0.4.7' });
    expect(() => au.installNow('dev-supervisor-1')).toThrow(/Close every open shift/);
    expect(updater.installs).toEqual([]);
  });

  it('the owner can switch it off: no checks, no install; on again checks at once', () => {
    const { au, updater, timers } = setup();
    expect(autoUpdateEnabled(db)).toBe(true);
    expect(au.setEnabled(false, 'dev-supervisor-1')).toMatchObject({ enabled: false, status: 'OFF' });
    timers[0]!.fn();
    expect(updater.checks).toBe(0);
    updater.emit('update-downloaded', { version: '0.4.7' });
    expect(updater.installs).toEqual([]);

    au.setEnabled(true, 'dev-supervisor-1');
    expect(updater.installs).toEqual([[true, true]]);
    const changes = db.prepare("SELECT worker_id, before_value, after_value FROM audit_log WHERE action = 'AUTO_UPDATE_SETTINGS_CHANGED' ORDER BY rowid").all();
    expect(changes).toEqual([
      { worker_id: 'dev-supervisor-1', before_value: '{"enabled":true}', after_value: '{"enabled":false}' },
      { worker_id: 'dev-supervisor-1', before_value: '{"enabled":false}', after_value: '{"enabled":true}' },
    ]);
  });

  it('a failed check is quiet and waits for the next one', () => {
    const { au, updater } = setup();
    updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED\n  at stack'));
    expect(au.state()).toMatchObject({ status: 'ERROR', error: 'net::ERR_INTERNET_DISCONNECTED' });
    updater.emit('update-not-available');
    expect(au.state()).toMatchObject({ status: 'IDLE', error: null });
  });

  it('does nothing where the app cannot update itself (a Mac, a dev run)', () => {
    const { au, updater, timers } = setup({ unsupportedReason: 'On a Mac, install updates from the download page.' });
    expect(au.state()).toMatchObject({ supported: false, enabled: false, status: 'UNSUPPORTED' });
    expect(timers).toEqual([]);
    expect(updater.autoDownload).toBe(false);
    expect(() => au.setEnabled(false, 'dev-supervisor-1')).toThrow(/Mac/);
  });
});
