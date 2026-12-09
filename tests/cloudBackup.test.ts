// Automatic online backup: the till snapshots its database, proves itself
// with its activation key and uploads to the one baked-in address; the central
// side accepts only vendor-signed keys.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  CLOUD_BACKUP_URL, DUE_AFTER_SHIFT_CLOSE_MS, _resetCloudBackup, backUpIfDue, configureCloudBackup,
  currentCloudBackupStatus, runCloudBackup, type CloudBackupConfig,
} from '../src/main/services/cloudBackup';
import { PUBLIC_KEY_B64, verifyActivationKey } from '../supabase/functions/_shared/activation';
import { machineHashOf } from '../src/main/services/machineId';
import { formatMachineCode } from '../src/shared/lib/activationCode';

/** The committed vector from tests/activation.test.ts: a real vendor-signed
 *  key for a synthetic machine. */
const FIXTURE_FP = 'counter-v1:test:fixture-machine';
const FIXTURE_KEY =
  '040N1-SDYR1-SAKPS-TGA4E-JTGC8-SMQGX-3NE9J-J0MV8-DXR44-9Q1RQ-1VHX0-KB81C-2CMW9-' +
  '9QP5R-M5BVS-BYS2W-YNRQH-Y0733-DYDPX-KFAG0-CJHBD-XP0TT-TMXB7-RHQX8-37SGN-ZE3BP-' +
  '7HRQA-2CCD9-JVWR1-8';

let dir = '';
let db: Database.Database;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counter-cloud-'));
  db = new Database(path.join(dir, 'counter.db'));
  db.exec(`CREATE TABLE device_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
           CREATE TABLE sales (id TEXT PRIMARY KEY, total_pesewas INTEGER NOT NULL);
           INSERT INTO sales VALUES ('s1', 12500), ('s2', 800);`);
});
afterEach(() => {
  _resetCloudBackup();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const activate = () => db.prepare("INSERT INTO device_config VALUES ('activation_key', ?)").run(FIXTURE_KEY);

/** Stands in for the `backup` function and Storage. */
function central(over: { uploadUrl?: string; failCommit?: boolean; putStatus?: number } = {}) {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  let uploaded: Buffer | null = null;
  const uploadUrl = over.uploadUrl ?? 'https://pakfonjgxcnxdkgpuafg.supabase.co/storage/v1/object/upload/sign/install-backups/x?token=t';
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT') {
      calls.push({ url, method: 'PUT', body: null });
      uploaded = Buffer.from(init.body as Uint8Array);
      return new Response('{}', { status: over.putStatus ?? 200 });
    }
    const body = JSON.parse(String(init?.body));
    calls.push({ url, method: 'POST', body });
    if (!await verifyActivationKey(body.activationKey)) return new Response('{"error":"unauthorized"}', { status: 401 });
    if (body.action === 'begin') return Response.json({ path: 'INSTALL/counter-x.db.gz', uploadUrl });
    if (over.failCommit) return new Response('{"error":"the upload did not arrive"}', { status: 409 });
    return Response.json({ ok: true, kept: 1 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, uploaded: () => uploaded };
}

const cfg = (over: Partial<CloudBackupConfig> = {}): CloudBackupConfig => ({
  db, userDataDir: dir, deviceId: 'dev-1234-abcd', edition: 'FRIENDLY', appVersion: '0.5.0', enabled: true, ...over,
});

describe('the central side checks the activation key', () => {
  it('uses the same vendor public key as the app', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '../src/main/services/activation.ts'), 'utf8');
    expect(app).toContain(`PUBLIC_KEY_B64 = '${PUBLIC_KEY_B64}'`);
  });

  it('accepts a genuine key and reads its machine code', async () => {
    const who = await verifyActivationKey(FIXTURE_KEY);
    expect(who?.machineCode).toBe(formatMachineCode(machineHashOf(FIXTURE_FP)).replace(/-/g, ''));
    expect(who?.licensee.length).toBeGreaterThan(0);
  });

  it('refuses a tampered key, a made-up one and a missing one', async () => {
    const tampered = FIXTURE_KEY.replace('040N1', '040N2');
    expect(await verifyActivationKey(tampered)).toBeNull();
    expect(await verifyActivationKey('ABCDE-12345')).toBeNull();
    expect(await verifyActivationKey(undefined)).toBeNull();
    expect(await verifyActivationKey('x'.repeat(5000))).toBeNull();
  });
});

describe('one upload', () => {
  it('sends a gzipped copy of the whole database to the baked-in address', async () => {
    activate();
    const c = central();
    const now = new Date('2026-12-07T21:00:00Z');
    const r = await runCloudBackup(cfg({ fetchImpl: c.fetchImpl, now: () => now }));
    expect(r).toMatchObject({ ok: true, at: now.toISOString(), path: 'INSTALL/counter-x.db.gz' });

    expect(c.calls.map((x) => `${x.method} ${x.body?.action ?? ''}`.trim())).toEqual(['POST begin', 'PUT', 'POST commit']);
    expect(c.calls[0]!.url).toBe(CLOUD_BACKUP_URL);
    expect(c.calls[0]!.body).toMatchObject({ deviceId: 'dev-1234-abcd', edition: 'FRIENDLY', appVersion: '0.5.0' });

    const gz = c.uploaded()!;
    expect(c.calls[2]!.body.sha256).toBe(crypto.createHash('sha256').update(gz).digest('hex'));
    const restored = path.join(dir, 'restored.db');
    fs.writeFileSync(restored, zlib.gunzipSync(gz));
    const copy = new Database(restored, { readonly: true });
    expect(copy.prepare('SELECT SUM(total_pesewas) AS t FROM sales').get()).toEqual({ t: 13300 });
    copy.close();

    expect(fs.existsSync(path.join(dir, 'cloud-backup-tmp'))).toBe(false);
    configureCloudBackup(cfg());
    expect(currentCloudBackupStatus()).toMatchObject({
      enabled: true, lastSuccessAt: now.toISOString(), lastSizeBytes: gz.length, lastError: null,
    });
  });

  it('does nothing before activation or when switched off', async () => {
    const c = central();
    expect(await runCloudBackup(cfg({ fetchImpl: c.fetchImpl }))).toMatchObject({ skipped: true, reason: 'not-activated' });
    activate();
    expect(await runCloudBackup(cfg({ fetchImpl: c.fetchImpl, enabled: false }))).toMatchObject({ skipped: true, reason: 'disabled' });
    expect(c.calls).toHaveLength(0);
  });

  it('never uploads the database to another host', async () => {
    activate();
    const c = central({ uploadUrl: 'https://evil.example/upload?token=t' });
    const r = await runCloudBackup(cfg({ fetchImpl: c.fetchImpl }));
    expect(r).toMatchObject({ ok: false, skipped: false });
    expect(c.calls.some((x) => x.method === 'PUT')).toBe(false);
  });

  it('keeps the last good backup on record when a later one fails', async () => {
    activate();
    const good = new Date('2026-12-06T21:00:00Z');
    await runCloudBackup(cfg({ fetchImpl: central().fetchImpl, now: () => good }));
    const later = new Date('2026-12-07T21:00:00Z');
    const r = await runCloudBackup(cfg({ fetchImpl: central({ failCommit: true }).fetchImpl, now: () => later }));
    expect(r).toMatchObject({ ok: false, skipped: false, error: 'online backup refused: the upload did not arrive' });
    configureCloudBackup(cfg());
    expect(currentCloudBackupStatus()).toMatchObject({
      lastSuccessAt: good.toISOString(), lastAttemptAt: later.toISOString(),
      lastError: 'online backup refused: the upload did not arrive',
    });
    expect(fs.existsSync(path.join(dir, 'cloud-backup-tmp'))).toBe(false);
  });

  it('reports an offline till as a failure, without throwing', async () => {
    activate();
    const offline = (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch;
    expect(await runCloudBackup(cfg({ fetchImpl: offline }))).toMatchObject({ ok: false, error: 'getaddrinfo ENOTFOUND' });
  });
});

describe('when a backup is due', () => {
  it('uploads once a day, and again after a shift close an hour later', async () => {
    activate();
    const c = central();
    let now = new Date('2026-12-07T08:00:00Z');
    configureCloudBackup(cfg({ fetchImpl: c.fetchImpl, now: () => now }));

    expect((await backUpIfDue()).ok).toBe(true);
    now = new Date('2026-12-07T08:30:00Z');
    expect(await backUpIfDue(DUE_AFTER_SHIFT_CLOSE_MS)).toMatchObject({ skipped: true, reason: 'not-due' });
    now = new Date('2026-12-07T19:00:00Z');
    expect(await backUpIfDue()).toMatchObject({ skipped: true, reason: 'not-due' });
    expect((await backUpIfDue(DUE_AFTER_SHIFT_CLOSE_MS)).ok).toBe(true);
    now = new Date('2026-12-08T16:00:00Z');
    expect((await backUpIfDue()).ok).toBe(true);
    expect(c.calls.filter((x) => x.method === 'PUT')).toHaveLength(3);
  });

  it('says why it is off', () => {
    configureCloudBackup(cfg({ enabled: false, disabledReason: 'Not in a development run.' }));
    expect(currentCloudBackupStatus()).toMatchObject({ enabled: false, disabledReason: 'Not in a development run.' });
  });
});
