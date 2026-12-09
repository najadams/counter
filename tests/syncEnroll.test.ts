// Automatic sync sign-up: an activated till gets its own sync login from the
// central store by itself, and a shop set up by hand elsewhere is left alone.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { readSyncConfig, writeSyncConfig } from '../src/main/sync/config';
import { CENTRAL_URL, enrollOnce, needsEnrolment, type EnrollConfig } from '../src/main/sync/enroll';
import { setState } from '../src/main/sync/state';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
let db: ReturnType<typeof Database>;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
});
afterEach(() => db.close());

const activate = () => db.prepare(
  `INSERT INTO device_config (key, value) VALUES ('activation_key', 'KEY-1')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
).run();

function central(reply: { status?: number; body?: unknown } = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json(reply.body ?? { shopId: 'QV075AEV-F1234', role: 'SHOP', token: 'cnt_new' }, { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const cfg = (over: Partial<EnrollConfig> = {}): EnrollConfig => ({
  db, deviceId: 'dev-1234-abcd', edition: 'FRIENDLY', enabled: true, ...over,
});

describe('automatic sync sign-up', () => {
  it('a new activated till signs up with its key and starts from nothing', async () => {
    activate();
    const c = central();
    const r = await enrollOnce(cfg({ fetchImpl: c.fetchImpl }));
    expect(r).toEqual({
      enrolled: true,
      config: { shopId: 'QV075AEV-F1234', role: 'SHOP', token: 'cnt_new', centralUrl: CENTRAL_URL },
    });
    expect(c.calls[0]!.url).toBe(`${CENTRAL_URL}enroll`);
    expect(c.calls[0]!.body).toMatchObject({ activationKey: 'KEY-1', deviceId: 'dev-1234-abcd', edition: 'FRIENDLY' });
    expect(c.calls[0]!.body['roleHint']).toBeUndefined();
    expect(readSyncConfig(db)).toEqual({ shopId: 'QV075AEV-F1234', role: 'SHOP', token: 'cnt_new', centralUrl: CENTRAL_URL });
    expect(needsEnrolment(db)).toBe(false);
    expect(await enrollOnce(cfg({ fetchImpl: c.fetchImpl }))).toEqual({ enrolled: false, reason: 'not-needed' });
  });

  it('a shop on the old central project signs up again, asking to keep its id and HQ role', async () => {
    activate();
    writeSyncConfig(db, { shopId: 'OSU', centralUrl: 'https://pakfonjgxcnxdkgpuafg.supabase.co/functions/v1/', token: 'cnt_old', role: 'HQ' });
    setState(db, 'pull_cursor', '42');
    expect(needsEnrolment(db)).toBe(true);
    const c = central({ body: { shopId: 'OSU', role: 'HQ', token: 'cnt_new' } });
    expect((await enrollOnce(cfg({ fetchImpl: c.fetchImpl }))).enrolled).toBe(true);
    expect(c.calls[0]!.body).toMatchObject({ shopIdHint: 'OSU', roleHint: 'HQ' });
    expect(readSyncConfig(db)).toMatchObject({ shopId: 'OSU', role: 'HQ', token: 'cnt_new', centralUrl: CENTRAL_URL });
    // A new store: send everything again, pull from the start.
    expect(db.prepare('SELECT COUNT(*) AS n FROM sync_state').get()).toEqual({ n: 0 });
  });

  it('a shop moved by v0.4.12 with a token the new store never issued signs up again', async () => {
    activate();
    writeSyncConfig(db, { shopId: 'OSU', centralUrl: CENTRAL_URL, token: 'cnt_old', role: 'SHOP' });
    expect(needsEnrolment(db)).toBe(true);
    expect((await enrollOnce(cfg({ fetchImpl: central().fetchImpl }))).enrolled).toBe(true);
    expect(needsEnrolment(db)).toBe(false);
  });

  it('leaves a shop set up by hand on another central store alone', async () => {
    activate();
    writeSyncConfig(db, { shopId: 'OSU', centralUrl: 'https://example.com/functions/v1/', token: 't', role: 'SHOP' });
    expect(needsEnrolment(db)).toBe(false);
    const c = central();
    expect(await enrollOnce(cfg({ fetchImpl: c.fetchImpl }))).toEqual({ enrolled: false, reason: 'not-needed' });
    expect(c.calls).toHaveLength(0);
  });

  it('does nothing before activation or when switched off', async () => {
    const c = central();
    expect(await enrollOnce(cfg({ fetchImpl: c.fetchImpl }))).toEqual({ enrolled: false, reason: 'not-activated' });
    activate();
    expect(await enrollOnce(cfg({ fetchImpl: c.fetchImpl, enabled: false }))).toEqual({ enrolled: false, reason: 'disabled' });
    expect(c.calls).toHaveLength(0);
  });

  it('a refusal or an offline till changes nothing and says why', async () => {
    activate();
    expect(await enrollOnce(cfg({ fetchImpl: central({ status: 401, body: { error: 'unauthorized' } }).fetchImpl })))
      .toEqual({ enrolled: false, reason: 'failed', error: 'sync sign-up refused: unauthorized' });
    const offline = (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch;
    expect(await enrollOnce(cfg({ fetchImpl: offline }))).toMatchObject({ reason: 'failed', error: 'getaddrinfo ENOTFOUND' });
    expect(readSyncConfig(db)).toBeNull();
  });
});
