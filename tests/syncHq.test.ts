// Choosing the HQ: "Make this branch HQ", the start-up role check, and what
// branches do when the HQ changes (src/main/sync/hq.ts, pull.ts).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { makeThisTillHq, queueWholeCatalog, refreshRoleFromCentral } from '../src/main/sync/hq';
import { applyCatalog, pullOnce } from '../src/main/sync/pull';
import { getState, setState } from '../src/main/sync/state';
import type { SyncConfig } from '../src/main/sync/config';
import type { PullResponse, PullTransport } from '../src/shared/sync';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
let db: ReturnType<typeof Database>;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
});
afterEach(() => db.close());

const cfg: SyncConfig = { shopId: 'OSU', centralUrl: 'https://central.test/functions/v1/', token: 'cnt_x', role: 'SHOP' };
const role = () => (db.prepare("SELECT value FROM device_config WHERE key='sync_role'").get() as { value: string } | undefined)?.value;
const outbox = (t: string) => (db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE table_name = ?').get(t) as { c: number }).c;
const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c;

function stubFetch(reply: unknown, status = 200, calls: Array<{ url: string; method: string; auth: string }> = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: String(init.method), auth: String((init.headers as Record<string, string>).authorization) });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('Make this branch HQ', () => {
  it('asks the central store with its own token, becomes HQ and queues its whole catalog', async () => {
    expect(count('products')).toBeGreaterThan(0);
    const calls: Array<{ url: string; method: string; auth: string }> = [];
    const r = await makeThisTillHq(db, cfg, stubFetch({ role: 'HQ', hqShopId: 'OSU' }, 200, calls));
    expect(r).toEqual({ role: 'HQ', hqShopId: 'OSU' });
    expect(calls).toEqual([{ url: 'https://central.test/functions/v1/hq', method: 'POST', auth: 'Bearer cnt_x' }]);
    expect(role()).toBe('HQ');
    for (const t of ['suppliers', 'products', 'product_units']) expect(outbox(t)).toBe(count(t));
    expect(outbox('workers')).toBe(0);

    // Pressing it again doesn't queue everything a second time.
    await makeThisTillHq(db, { ...cfg, role: 'HQ' }, stubFetch({ role: 'HQ', hqShopId: 'OSU' }));
    expect(outbox('products')).toBe(count('products'));
  });

  it('a refusal changes nothing and says why', async () => {
    await expect(makeThisTillHq(db, cfg, stubFetch({ error: 'unauthorized' }, 401))).rejects.toThrow('unauthorized');
    expect(role()).not.toBe('HQ');
    expect(outbox('products')).toBe(0);
  });

  it('queues suppliers before products before units, so a branch applies a page in one pass', () => {
    queueWholeCatalog(db);
    const order = (db.prepare('SELECT table_name FROM sync_outbox ORDER BY seq').all() as Array<{ table_name: string }>)
      .map((r) => r.table_name).filter((t, i, a) => a.indexOf(t) === i);
    expect(order.slice(0, 3)).toEqual(['suppliers', 'products', 'product_units']);
  });
});

describe('start-up role check', () => {
  it('an HQ that the company moved away from goes back to being a branch', async () => {
    db.prepare("INSERT OR REPLACE INTO device_config (key, value) VALUES ('sync_role', 'HQ')").run();
    const r = await refreshRoleFromCentral(db, { ...cfg, role: 'HQ' }, stubFetch({ role: 'SHOP', hqShopId: 'TEMA' }));
    expect(r.changed).toBe(true);
    expect(r.config.role).toBe('SHOP');
    expect(role()).toBe('SHOP');
  });

  it('a till the central store has as HQ becomes HQ and queues its catalog', async () => {
    const r = await refreshRoleFromCentral(db, cfg, stubFetch({ role: 'HQ', hqShopId: 'OSU' }));
    expect(r.config.role).toBe('HQ');
    expect(outbox('products')).toBe(count('products'));
  });

  it('offline or refused, it keeps the role it had', async () => {
    const offline = (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch;
    const r = await refreshRoleFromCentral(db, cfg, offline);
    expect(r).toMatchObject({ changed: false, config: cfg });
    expect(r.error).toContain('ENOTFOUND');
    const r2 = await refreshRoleFromCentral(db, cfg, stubFetch({ error: 'not found' }, 404));
    expect(r2.changed).toBe(false);
  });
});

describe('a branch when the HQ changes', () => {
  function supplierRow(id: string): Record<string, unknown> {
    return { ...(db.prepare('SELECT * FROM suppliers LIMIT 1').get() as Record<string, unknown>), id, name: `S ${id}` };
  }

  it('starts its catalog cursor again from 0, since the new HQ counts from its own start', async () => {
    setState(db, 'pull_cursor', '900');
    setState(db, 'pull_hq', 'OSU');
    const asked: number[] = [];
    const transport: PullTransport = {
      fetchCatalog: async (since): Promise<PullResponse> => {
        asked.push(since);
        return since < 3
          ? { rows: [{ cursor: 3, table: 'suppliers', data: supplierRow('s-tema') }], cursor: 3, hq: 'TEMA' }
          : { rows: [], cursor: since, hq: 'TEMA' };
      },
    };
    const r = await pullOnce(db, transport);
    expect(asked).toEqual([900, 0]);
    expect(r).toEqual({ applied: 1, cursor: 3 });
    expect(getState(db, 'pull_hq')).toBe('TEMA');
    expect(count("suppliers WHERE id = 's-tema'")).toBe(1);
  });

  it('the first HQ it hears of keeps the cursor it has', async () => {
    setState(db, 'pull_cursor', '5');
    const asked: number[] = [];
    await pullOnce(db, { fetchCatalog: async (since) => { asked.push(since); return { rows: [], cursor: since, hq: 'OSU' }; } });
    expect(asked).toEqual([5]);
    expect(getState(db, 'pull_hq')).toBe('OSU');
    expect(getState(db, 'pull_cursor')).toBe('5');
  });

  it("skips an HQ product with the same code as the branch's own, and keeps going", () => {
    const own = db.prepare('SELECT * FROM products LIMIT 1').get() as Record<string, unknown>;
    const clash = { ...own, id: 'hq-prod-1', barcode: null };          // same SKU, another id
    const fine = { ...own, id: 'hq-prod-2', sku: 'HQ-ONLY-1', barcode: null, name: 'HQ only' };
    const skipped = applyCatalog(db, [
      { cursor: 1, table: 'products', data: clash },
      { cursor: 2, table: 'products', data: fine },
    ]);
    expect(skipped).toBe(1);
    expect(count("products WHERE id = 'hq-prod-1'")).toBe(0);
    expect(count("products WHERE id = 'hq-prod-2'")).toBe(1);
  });

  it("applies a row whose author isn't on this till as the SYSTEM worker's", () => {
    const sup = { ...supplierRow('s-hq-author'), created_by: 'hq-owner-x', updated_by: 'hq-owner-x' };
    expect(applyCatalog(db, [{ cursor: 1, table: 'suppliers', data: sup }])).toBe(0);
    expect(db.prepare("SELECT created_by, updated_by FROM suppliers WHERE id = 's-hq-author'").get())
      .toEqual({ created_by: 'sys-system', updated_by: 'sys-system' });
  });

  it('a skipped row is counted for the pull', async () => {
    const own = db.prepare('SELECT * FROM products LIMIT 1').get() as Record<string, unknown>;
    await pullOnce(db, {
      fetchCatalog: async (since) => since < 1
        ? { rows: [{ cursor: 1, table: 'products', data: { ...own, id: 'hq-clash', barcode: null } }], cursor: 1, hq: 'OSU' }
        : { rows: [], cursor: since, hq: 'OSU' },
    });
    expect(getState(db, 'pull_skipped')).toBe('1');
    expect(getState(db, 'pull_cursor')).toBe('1');
  });
});
