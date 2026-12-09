// Automatic online backup: a copy of this till's whole database, kept off the
// premises with no setup.
//
// Every activated Counter does this by itself. About once a day (and after an
// evening shift close) the main process snapshots counter.db, gzips it and
// uploads it to the one address baked in below, the `backup` function of the
// central Supabase project (supabase/functions/backup). The install proves
// itself with its activation key, so there is no token to enter and nothing in
// Settings to switch on. The newest 7 snapshots per install are kept.
//
// A till is often offline, so a failed upload is quiet: it is logged, shown in
// Settings -> About, and tried again within the hour. Nothing here can stop a
// sale or a shift close. The local backup (scripts/backup.cjs, CLAUDE.md §4)
// is unchanged and still the first line; this is the copy that survives a
// fire or a stolen PC. Photos are not included.
//
// COUNTER_CLOUD_BACKUP=0 turns it off for an install. Dev runs don't upload
// unless COUNTER_CLOUD_BACKUP=1. COUNTER_CLOUD_BACKUP_URL points it elsewhere
// (a test stub).

import type { Database as DB } from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';

/** The one address every Counter backs up to. */
export const CLOUD_BACKUP_URL = 'https://pakfonjgxcnxdkgpuafg.supabase.co/functions/v1/backup';

const STATE_FILE = 'last_cloud_backup.json';
const WORK_DIR = 'cloud-backup-tmp';
/** The bucket refuses anything bigger; say so before uploading. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/** A backup is due once the last good one is this old. */
export const DUE_AFTER_MS = 20 * 60 * 60 * 1000;
/** After a shift close, a backup newer than this is recent enough. */
export const DUE_AFTER_SHIFT_CLOSE_MS = 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 3 * 60 * 1000;
const CHECK_EVERY_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

export type CloudBackupEdition = 'STANDARD' | 'VAT' | 'FRIENDLY' | 'COUNTERS';

export interface CloudBackupConfig {
  db: DB;
  userDataDir: string;
  deviceId: string;
  edition: CloudBackupEdition;
  appVersion: string;
  /** False in a dev run or when switched off: nothing is uploaded. */
  enabled: boolean;
  /** Why it is off, for Settings -> About. */
  disabledReason?: string | null;
  url?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  log?: (message: string) => void;
}

export interface CloudBackupStatus {
  enabled: boolean;
  disabledReason: string | null;
  /** When a snapshot last reached the online store. */
  lastSuccessAt: string | null;
  lastSizeBytes: number | null;
  lastAttemptAt: string | null;
  /** Why the most recent attempt failed, when it did. */
  lastError: string | null;
  running: boolean;
}

export type CloudBackupResult =
  | { ok: true; at: string; sizeBytes: number; path: string }
  | { ok: false; skipped: true; reason: 'disabled' | 'not-activated' | 'not-due' | 'already-running' }
  | { ok: false; skipped: false; error: string };

interface StoredState {
  lastSuccessAt: string | null;
  lastSizeBytes: number | null;
  lastAttemptAt: string | null;
  lastError: string | null;
}
const EMPTY: StoredState = { lastSuccessAt: null, lastSizeBytes: null, lastAttemptAt: null, lastError: null };

function readState(userDataDir: string): StoredState {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir, STATE_FILE), 'utf8')) as Partial<StoredState>;
    return {
      lastSuccessAt: typeof raw.lastSuccessAt === 'string' ? raw.lastSuccessAt : null,
      lastSizeBytes: typeof raw.lastSizeBytes === 'number' ? raw.lastSizeBytes : null,
      lastAttemptAt: typeof raw.lastAttemptAt === 'string' ? raw.lastAttemptAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    };
  } catch {
    return { ...EMPTY };
  }
}

function writeState(userDataDir: string, state: StoredState): void {
  try {
    fs.writeFileSync(path.join(userDataDir, STATE_FILE), JSON.stringify(state, null, 2));
  } catch {
    // A full or read-only disk only costs the memory of when it last ran.
  }
}

function activationKey(db: DB): string | null {
  const row = db.prepare("SELECT value FROM device_config WHERE key = 'activation_key'").get() as
    | { value: string } | undefined;
  return row?.value || null;
}

async function postJson(
  doFetch: typeof fetch, url: string, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let parsed: Record<string, unknown> = {};
  try { parsed = await res.json() as Record<string, unknown>; } catch { /* not JSON */ }
  if (!res.ok) {
    const why = typeof parsed['error'] === 'string' ? parsed['error'] : `HTTP ${res.status}`;
    throw new Error(`online backup refused: ${why}`);
  }
  return parsed;
}

/** Snapshot the open database into a gzipped file. SQLite's online backup
 *  copies a consistent image while the till keeps selling, a few pages at a
 *  time, so the main process is never held up. */
export async function snapshotGz(db: DB, workDir: string): Promise<{ file: string; sizeBytes: number; sha256: string }> {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const plain = path.join(workDir, 'snapshot.db');
  const file = path.join(workDir, 'snapshot.db.gz');
  await db.backup(plain);
  await pipeline(fs.createReadStream(plain), zlib.createGzip({ level: 6 }), fs.createWriteStream(file));
  fs.rmSync(plain, { force: true });
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return { file, sizeBytes: fs.statSync(file).size, sha256: hash.digest('hex') };
}

/** One upload, start to finish. Never throws. */
export async function runCloudBackup(cfg: CloudBackupConfig): Promise<CloudBackupResult> {
  if (!cfg.enabled) return { ok: false, skipped: true, reason: 'disabled' };
  const key = activationKey(cfg.db);
  if (!key) return { ok: false, skipped: true, reason: 'not-activated' };

  const now = (cfg.now ?? (() => new Date()))();
  const url = cfg.url ?? CLOUD_BACKUP_URL;
  const doFetch = cfg.fetchImpl ?? fetch;
  const workDir = path.join(cfg.userDataDir, WORK_DIR);
  const previous = readState(cfg.userDataDir);
  const who = { activationKey: key, deviceId: cfg.deviceId, edition: cfg.edition, appVersion: cfg.appVersion };

  try {
    const snap = await snapshotGz(cfg.db, workDir);
    if (snap.sizeBytes > MAX_UPLOAD_BYTES) {
      throw new Error(`the database is too big to back up online (${Math.round(snap.sizeBytes / 1_048_576)} MB compressed)`);
    }

    const begun = await postJson(doFetch, url, { action: 'begin', ...who });
    const uploadUrl = typeof begun['uploadUrl'] === 'string' ? begun['uploadUrl'] : '';
    const objectPath = typeof begun['path'] === 'string' ? begun['path'] : '';
    // The database only ever goes to the baked-in host, whatever the reply says.
    if (!uploadUrl || !objectPath || new URL(uploadUrl).host !== new URL(url).host) {
      throw new Error('online backup: unexpected reply');
    }

    const put = await doFetch(uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/gzip', 'x-upsert': 'true' },
      body: fs.readFileSync(snap.file),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!put.ok) throw new Error(`online backup upload failed: HTTP ${put.status}`);

    await postJson(doFetch, url, {
      action: 'commit', ...who, path: objectPath, sha256: snap.sha256, takenAt: now.toISOString(),
    });

    writeState(cfg.userDataDir, {
      lastSuccessAt: now.toISOString(), lastSizeBytes: snap.sizeBytes, lastAttemptAt: now.toISOString(), lastError: null,
    });
    return { ok: true, at: now.toISOString(), sizeBytes: snap.sizeBytes, path: objectPath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    writeState(cfg.userDataDir, { ...previous, lastAttemptAt: now.toISOString(), lastError: error });
    return { ok: false, skipped: false, error };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// --- the running till's state ---------------------------------------------

let config: CloudBackupConfig | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

export function cloudBackupSwitchedOff(): boolean {
  return process.env['COUNTER_CLOUD_BACKUP'] === '0';
}

/** Remember what is running. Needed by the status handler even where nothing
 *  runs on a timer (tests, the LAN preview). */
export function configureCloudBackup(cfg: CloudBackupConfig): void {
  config = cfg;
}

export function currentCloudBackupStatus(): CloudBackupStatus | null {
  if (!config) return null;
  return {
    enabled: config.enabled,
    disabledReason: config.enabled ? null : (config.disabledReason ?? 'Switched off on this computer.'),
    ...readState(config.userDataDir),
    running,
  };
}

/** Upload if the last good backup is older than `maxAgeMs`. Never throws, and
 *  never runs two at once. */
export async function backUpIfDue(maxAgeMs: number = DUE_AFTER_MS): Promise<CloudBackupResult> {
  if (!config || !config.enabled) return { ok: false, skipped: true, reason: 'disabled' };
  if (running) return { ok: false, skipped: true, reason: 'already-running' };
  const now = (config.now ?? (() => new Date()))();
  const last = readState(config.userDataDir).lastSuccessAt;
  if (last && now.getTime() - new Date(last).getTime() < maxAgeMs) {
    return { ok: false, skipped: true, reason: 'not-due' };
  }
  running = true;
  try {
    const result = await runCloudBackup(config);
    if (result.ok) config.log?.(`[cloud-backup] saved ${result.sizeBytes} bytes as ${result.path}`);
    else if (!result.skipped) config.log?.(`[cloud-backup] failed (will retry): ${result.error}`);
    return result;
  } finally {
    running = false;
  }
}

/** Check shortly after start and every hour. Returns a stop function. Call
 *  configureCloudBackup first. */
export function startCloudBackups(): () => void {
  if (!config || !config.enabled) return () => {};
  const run = async () => {
    await backUpIfDue();
    timer = setTimeout(() => void run(), CHECK_EVERY_MS);
    timer.unref?.();
  };
  timer = setTimeout(() => void run(), FIRST_CHECK_DELAY_MS);
  timer.unref?.();
  return () => { if (timer) clearTimeout(timer); timer = null; };
}

/** Test hook: forget the running till's state. */
export function _resetCloudBackup(): void {
  if (timer) clearTimeout(timer);
  config = null; timer = null; running = false;
}
