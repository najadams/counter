// Shop-side pull: fetch HQ catalog from the central store and apply it locally
// (Phase 3c). Runs only on shops (sync_role != 'HQ'); HQ is the source.
//
// Applying upserts by id. On a shop the master capture triggers (migration
// 0033) are HQ-gated off, so applying never re-enqueues — no feedback loop.
//
// A branch that already had its own catalog before it got an HQ (every till
// signs itself up, src/main/sync/enroll.ts) can hold a product with the same
// code as one of HQ's under another id. Such a row can't apply; it is skipped
// and counted (`pull_skipped`) rather than stalling the pull for good. A row
// whose author isn't on this till is applied as the SYSTEM worker's.

import type { Database as DB } from 'better-sqlite3';
import log from 'electron-log/main';
import { SYNCED_MASTER_TABLES, type PullTransport, type PullRow } from '../../shared/sync.js';
import { getState, setState } from './state.js';

const MASTER = new Set<string>(SYNCED_MASTER_TABLES);
/** Parents before children, so a page applies in one pass with FKs checked. */
const APPLY_ORDER: Record<string, number> = {
  workers: 0, suppliers: 1, products: 2, product_units: 3, pricing_tiers: 4, promotions: 5,
};
const SYSTEM_WORKER = 'sys-system';

export interface PullResult { applied: number; cursor: number; }

export async function pullOnce(db: DB, transport: PullTransport, limit = 500): Promise<PullResult> {
  let since = Number(getState(db, 'pull_cursor') ?? '0');
  let resp = await transport.fetchCatalog(since, limit);
  // The cursor counts the HQ's own outbox seq. A new HQ counts from its own
  // start, so begin again from 0 (rows upsert by id; nothing doubles).
  // The first HQ a till hears of is the one its cursor already counts.
  const knownHq = getState(db, 'pull_hq');
  if (typeof resp.hq === 'string' && resp.hq !== knownHq) {
    setState(db, 'pull_hq', resp.hq);
    if (knownHq !== undefined && since !== 0) {
      setState(db, 'pull_cursor', '0');
      since = 0;
      resp = await transport.fetchCatalog(0, limit);
    }
  }
  if (resp.rows.length === 0) return { applied: 0, cursor: since };
  const skipped = applyCatalog(db, resp.rows);
  if (skipped > 0) {
    setState(db, 'pull_skipped', String(Number(getState(db, 'pull_skipped') ?? '0') + skipped));
    log.warn(`[sync] ${skipped} catalog row(s) from HQ skipped (same code as this branch's own, or missing parent)`);
  }
  setState(db, 'pull_cursor', String(resp.cursor));
  setState(db, 'last_pull_at', new Date().toISOString());
  return { applied: resp.rows.length, cursor: resp.cursor };
}

/** Upsert a page of catalog rows in one transaction, parents first. A row that
 *  can't apply (a unique code clash, a parent this till lacks) is rolled back on
 *  its own and skipped. Returns how many were skipped. */
export function applyCatalog(db: DB, rows: PullRow[]): number {
  const ordered = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => ((APPLY_ORDER[a.r.table] ?? 9) - (APPLY_ORDER[b.r.table] ?? 9)) || (a.i - b.i))
    .map((x) => x.r);
  let skipped = 0;
  const workerExists = db.prepare('SELECT 1 FROM workers WHERE id = ?');
  db.transaction(() => {
    for (const r of ordered) {
      if (!MASTER.has(r.table)) continue;            // ignore non-catalog tables
      const data = { ...r.data };
      for (const col of ['created_by', 'updated_by']) {
        const who = data[col];
        if (typeof who === 'string' && !workerExists.get(who)) data[col] = SYSTEM_WORKER;
      }
      try {
        db.transaction(() => applyMasterRow(db, r.table, data))();
      } catch {
        skipped += 1;
      }
    }
  })();
  return skipped;
}

function applyMasterRow(db: DB, table: string, data: Record<string, unknown>): void {
  const cols = Object.keys(data);
  if (!cols.includes('id')) return;
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})
               ON CONFLICT(id) DO UPDATE SET ${updates}`;
  db.prepare(sql).run(...(cols.map((c) => data[c]) as unknown[]));
}

export interface PullWorkerHandle { stop(): void; }

export function startPullWorker(db: DB, transport: PullTransport, opts?: { intervalMs?: number }): PullWorkerHandle {
  const intervalMs = opts?.intervalMs ?? 30_000;
  let stopped = false;
  let running = false;
  const tick = async (): Promise<void> => {
    if (stopped || running) return;
    if (isHq(db)) return;                        // HQ is the source; it doesn't pull
    running = true;
    try {
      let r = await pullOnce(db, transport);
      while (!stopped && r.applied > 0) r = await pullOnce(db, transport);
    } catch (err) {
      log.warn('[sync] pull failed (will retry):', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  return { stop() { stopped = true; clearInterval(timer); } };
}

function isHq(db: DB): boolean {
  const row = db.prepare("SELECT value FROM device_config WHERE key = 'sync_role'").get() as { value: string } | undefined;
  return row?.value === 'HQ';
}
