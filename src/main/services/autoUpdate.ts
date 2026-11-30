// Automatic updates: download a newer Counter in the background and install
// it only when no shift is open anywhere, so a till never restarts under a
// cashier mid-sale.
//
// Each edition has its own update channel (friendly.yml for Counter Friendly;
// `publish.channel` in electron-builder.*.cjs), so a till only ever moves to a
// newer build of its own edition. Updates come from this project's GitHub
// releases through electron-updater, which checks the download's sha512
// against the release's channel file before installing it.
//
// Windows (NSIS) and Linux (AppImage) only. macOS needs a code-signed app to
// replace itself, which Counter isn't yet; Macs keep the update notice.
//
// The owner can switch it off in Settings → About (device_config
// auto_update_enabled = '0'). COUNTER_UPDATE_CHECK=0 or COUNTER_AUTO_UPDATE=0
// turns it off for the whole install. Before the new version migrates the
// database it still takes its pre-migration snapshot (§4), so a bad release
// rolls back the way the runbook describes.
//
// The logic here takes the updater, the clock and "is a shift open?" as
// arguments, so tests drive it without Electron or GitHub.

import type { Database as DB } from 'better-sqlite3';
import { logAudit } from '../db/audit.js';
import { SYSTEM_WORKER_ID } from '../../shared/lib/constants.js';

export type AutoUpdateStatus =
  | 'UNSUPPORTED' // macOS, a dev run, or switched off for the install
  | 'OFF'         // the owner switched it off
  | 'IDLE'        // waiting for the next check
  | 'CHECKING'
  | 'DOWNLOADING'
  | 'READY'       // downloaded; installs when no shift is open
  | 'INSTALLING'
  | 'ERROR';

export interface AutoUpdateState {
  supported: boolean;
  enabled: boolean;
  status: AutoUpdateStatus;
  /** The version being downloaded or ready to install. */
  version: string | null;
  percent: number | null;
  /** Why the last check or download failed. */
  error: string | null;
  /** Why it isn't supported here, in words for the About page. */
  unsupportedReason: string | null;
}

/** The part of electron-updater's autoUpdater this uses. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'checking-for-update', fn: () => void): unknown;
  on(event: 'update-available', fn: (info: { version: string }) => void): unknown;
  on(event: 'update-not-available', fn: () => void): unknown;
  on(event: 'download-progress', fn: (p: { percent: number }) => void): unknown;
  on(event: 'update-downloaded', fn: (info: { version: string }) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
}

export interface AutoUpdateDeps {
  db: DB;
  deviceId: string;
  updater: Updater | null;
  /** Null when this build can update itself; otherwise why not. */
  unsupportedReason: string | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  log?: (msg: string) => void;
}

const ENABLED_KEY = 'auto_update_enabled';
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
/** How often a downloaded update looks for a moment with no shift open. */
const INSTALL_POLL_MS = 5 * 60 * 1000;

export function autoUpdateEnabled(db: DB): boolean {
  const row = db.prepare('SELECT value FROM device_config WHERE key = ?').get(ENABLED_KEY) as { value: string } | undefined;
  return row?.value !== '0';
}

function saveEnabled(db: DB, enabled: boolean): void {
  db.prepare(
    `INSERT INTO device_config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                    set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(ENABLED_KEY, enabled ? '1' : '0');
}

/** A shift open on any till (desk or phone) means someone may be selling. */
export function anyShiftOpen(db: DB): boolean {
  return !!db.prepare('SELECT 1 FROM shifts WHERE closed_at IS NULL LIMIT 1').get();
}

export class AutoUpdater {
  private status: AutoUpdateStatus;
  private version: string | null = null;
  private percent: number | null = null;
  private error: string | null = null;
  private started = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly log: (msg: string) => void;

  constructor(private readonly deps: AutoUpdateDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
    this.log = deps.log ?? (() => {});
    this.status = !this.supported ? 'UNSUPPORTED' : autoUpdateEnabled(deps.db) ? 'IDLE' : 'OFF';
  }

  private get supported(): boolean {
    return !!this.deps.updater && !this.deps.unsupportedReason;
  }

  state(): AutoUpdateState {
    return {
      supported: this.supported,
      enabled: this.supported && autoUpdateEnabled(this.deps.db),
      status: this.status,
      version: this.version,
      percent: this.percent,
      error: this.error,
      unsupportedReason: this.supported ? null : this.deps.unsupportedReason ?? 'Not available on this computer.',
    };
  }

  /** Wires the updater's events and schedules the checks. Safe to call once. */
  start(): void {
    const u = this.deps.updater;
    if (!u || !this.supported || this.started) return;
    this.started = true;
    u.autoDownload = true;
    // Never install on an ordinary quit: closing the till at the end of the
    // day must not turn into a surprise install. Installs go through
    // tryInstall, which checks no shift is open.
    u.autoInstallOnAppQuit = false;
    u.allowDowngrade = false;
    u.allowPrerelease = false;

    u.on('checking-for-update', () => { if (this.status !== 'READY') this.status = 'CHECKING'; });
    u.on('update-available', (info) => {
      this.status = 'DOWNLOADING';
      this.version = info.version;
      this.percent = 0;
      this.log(`[auto-update] downloading ${info.version}`);
    });
    u.on('update-not-available', () => { if (this.status !== 'READY') this.status = 'IDLE'; this.error = null; });
    u.on('download-progress', (p) => { this.percent = Math.round(p.percent); });
    u.on('update-downloaded', (info) => {
      this.status = 'READY';
      this.version = info.version;
      this.percent = 100;
      this.error = null;
      this.log(`[auto-update] ${info.version} downloaded; installs when no shift is open`);
      logAudit(this.deps.db, {
        workerId: SYSTEM_WORKER_ID, action: 'UPDATE_DOWNLOADED', entityType: 'app', entityId: 'update',
        afterValue: { version: info.version }, deviceId: this.deps.deviceId,
      });
      this.tryInstall();
    });
    u.on('error', (err) => {
      // A till is often offline: a failed check waits for the next one.
      if (this.status !== 'READY') this.status = 'ERROR';
      this.error = err.message.split('\n')[0]!.slice(0, 200);
      this.log(`[auto-update] ${this.error}`);
    });

    this.setTimer(() => this.checkLoop(), FIRST_CHECK_MS);
    this.setTimer(() => this.installLoop(), INSTALL_POLL_MS);
  }

  private checkLoop(): void {
    void this.checkNow();
    this.setTimer(() => this.checkLoop(), CHECK_EVERY_MS);
  }

  private installLoop(): void {
    this.tryInstall();
    this.setTimer(() => this.installLoop(), INSTALL_POLL_MS);
  }

  /** Asks GitHub now (also used by the About page's Check now). */
  async checkNow(): Promise<void> {
    const u = this.deps.updater;
    if (!u || !this.supported || !autoUpdateEnabled(this.deps.db) || this.status === 'READY' || this.status === 'INSTALLING') return;
    try {
      await u.checkForUpdates();
    } catch (err) {
      this.status = 'ERROR';
      this.error = err instanceof Error ? err.message.split('\n')[0]!.slice(0, 200) : String(err);
    }
  }

  /** Installs a downloaded update if nobody can be mid-sale: no shift open on
   *  any till. Returns whether it started the install. */
  tryInstall(): boolean {
    const u = this.deps.updater;
    if (!u || this.status !== 'READY' || !autoUpdateEnabled(this.deps.db)) return false;
    if (anyShiftOpen(this.deps.db)) return false;
    return this.install('AUTO');
  }

  /** Owner's "Install now". Still refuses while a shift is open. */
  installNow(workerId: string): void {
    if (this.status !== 'READY') throw new Error('No update has been downloaded yet.');
    if (anyShiftOpen(this.deps.db)) throw new Error('Close every open shift first, so nobody is selling when Counter restarts.');
    this.install(workerId);
  }

  private install(by: string): boolean {
    const u = this.deps.updater!;
    this.status = 'INSTALLING';
    this.log(`[auto-update] installing ${this.version} (${by === 'AUTO' ? 'no shift open' : 'owner asked'})`);
    logAudit(this.deps.db, {
      workerId: by === 'AUTO' ? SYSTEM_WORKER_ID : by, action: 'UPDATE_INSTALLING', entityType: 'app', entityId: 'update',
      afterValue: { version: this.version, trigger: by === 'AUTO' ? 'NO_SHIFT_OPEN' : 'OWNER' }, deviceId: this.deps.deviceId,
    });
    // Silent install, then start Counter again.
    u.quitAndInstall(true, true);
    return true;
  }

  /** The owner's switch. Turning it on checks straight away. */
  setEnabled(enabled: boolean, workerId: string): AutoUpdateState {
    if (!this.supported) throw new Error(this.state().unsupportedReason ?? 'Automatic updates are not available here.');
    const before = autoUpdateEnabled(this.deps.db);
    saveEnabled(this.deps.db, enabled);
    if (before !== enabled) {
      logAudit(this.deps.db, {
        workerId, action: 'AUTO_UPDATE_SETTINGS_CHANGED', entityType: 'device_config', entityId: ENABLED_KEY,
        beforeValue: { enabled: before }, afterValue: { enabled }, deviceId: this.deps.deviceId,
      });
    }
    if (!enabled && this.status !== 'READY') this.status = 'OFF';
    if (enabled && this.status === 'OFF') {
      this.status = 'IDLE';
      void this.checkNow();
    }
    // Already downloaded while it was off: install now if nobody is selling.
    if (enabled) this.tryInstall();
    return this.state();
  }
}
