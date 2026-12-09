// Which till is its company's HQ — the one whose catalog flows down to every
// branch. The central store decides (supabase/functions/hq); a till keeps a
// copy in device_config.sync_role, which gates catalog capture (migration 0033)
// and the pull worker (pull.ts).
//
// - Settings -> Sync -> "Make this branch HQ" (OWNER/FOUNDER) calls makeThisTillHq.
//   The company's previous HQ becomes a branch.
// - At start-up every till asks for its role (refreshRoleFromCentral), so the
//   old HQ goes back to pulling the catalog. Offline, it keeps the role it had.
//
// A till that becomes HQ queues its whole catalog to send: while it was a
// branch its catalog edits weren't captured, so the central store has none of
// it. Workers aren't queued (catalog rows apply on branches without them; see
// pull.ts), only catalog edits made from now on carry them.

import type { Database as DB } from 'better-sqlite3';
import type { SyncConfig } from './config.js';

/** Sent in parent-first order, so a branch can apply each page in one pass. */
const CATALOG_TABLES = ['suppliers', 'products', 'product_units', 'pricing_tiers', 'promotions'] as const;

export interface CentralRole { role: 'HQ' | 'SHOP'; hqShopId: string | null }

async function callHq(cfg: SyncConfig, method: 'GET' | 'POST', fetchImpl: typeof fetch = fetch): Promise<CentralRole> {
  const base = cfg.centralUrl.endsWith('/') ? cfg.centralUrl : `${cfg.centralUrl}/`;
  const res = await fetchImpl(new URL('hq', base).toString(), {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
    body: method === 'POST' ? '{}' : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  let body: Record<string, unknown> = {};
  try { body = await res.json() as Record<string, unknown>; } catch { /* not JSON */ }
  if (!res.ok) {
    throw new Error(typeof body['error'] === 'string' ? body['error'] : `central store answered HTTP ${res.status}`);
  }
  const role = body['role'];
  if (role !== 'HQ' && role !== 'SHOP') throw new Error('central store: unexpected reply');
  return { role, hqShopId: typeof body['hqShopId'] === 'string' ? body['hqShopId'] : null };
}

function setRole(db: DB, role: 'HQ' | 'SHOP'): void {
  db.prepare(
    `INSERT INTO device_config (key, value) VALUES ('sync_role', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
       set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(role);
}

/** Queue every catalog row to send, as HQ's capture triggers would have. */
export function queueWholeCatalog(db: DB): number {
  let queued = 0;
  db.transaction(() => {
    for (const table of CATALOG_TABLES) {
      queued += db.prepare(
        `INSERT INTO sync_outbox (table_name, row_pk, op) SELECT ?, id, 'UPDATE' FROM ${table} ORDER BY rowid`,
      ).run(table).changes;
    }
  })();
  return queued;
}

/** Become HQ locally: the role, then the whole catalog queued. Idempotent. */
function becomeHq(db: DB): void {
  db.transaction(() => {
    const was = (db.prepare("SELECT value FROM device_config WHERE key = 'sync_role'").get() as { value: string } | undefined)?.value;
    setRole(db, 'HQ');
    if (was !== 'HQ') queueWholeCatalog(db);
  })();
}

/** Settings -> Sync -> "Make this branch HQ". Throws with the central store's reason. */
export async function makeThisTillHq(db: DB, cfg: SyncConfig, fetchImpl?: typeof fetch): Promise<CentralRole> {
  const r = await callHq(cfg, 'POST', fetchImpl);
  becomeHq(db);
  return r;
}

/** Start-up check: take the role the central store has for this till. Never
 *  throws; returns the config the workers should start with. */
export async function refreshRoleFromCentral(
  db: DB, cfg: SyncConfig, fetchImpl?: typeof fetch,
): Promise<{ config: SyncConfig; changed: boolean; error?: string }> {
  try {
    const { role } = await callHq(cfg, 'GET', fetchImpl);
    if (role === cfg.role) return { config: cfg, changed: false };
    if (role === 'HQ') becomeHq(db); else setRole(db, 'SHOP');
    return { config: { ...cfg, role }, changed: true };
  } catch (err) {
    return { config: cfg, changed: false, error: err instanceof Error ? err.message : String(err) };
  }
}
