// Phase 3b: the shop-side push worker. Drains sync_outbox to an injected
// transport, acking only what the (fake) central store confirms.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';
import { pushOnce } from '../src/main/sync/push';
import { collectBatch } from '../src/main/sync/outbox';
import type { SyncTransport, PushBatch } from '../src/shared/sync';
import { SYNCED_EVENT_TABLES, MUTABLE_EVENT_TABLES } from '../src/shared/sync';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
let db: ReturnType<typeof Database>;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir);
  runSeed(db, { includeDevFixtures: true });
});
afterEach(() => db.close());

function insertAudit(id: string): void {
  db.prepare(
    `INSERT INTO audit_log (id, worker_id, action, entity_type, entity_id, device_id)
     VALUES (?, 'dev-counter-1', 'TEST', 'sales', ?, 'host')`,
  ).run(id, 'e-' + id);
}
const unacked = () =>
  (db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE acked_at IS NULL').get() as { c: number }).c;

/** A fake central store: idempotent upsert by (shop, table, id); acks the max
 *  seq it has ever seen. Records the batches it received. */
function fakeCentral() {
  const seen = new Map<string, Set<string>>();
  const batches: PushBatch[] = [];
  let maxSeq = 0;
  const transport: SyncTransport = {
    async send(batch) {
      batches.push(batch);
      let s = seen.get(batch.shopId);
      if (!s) { s = new Set(); seen.set(batch.shopId, s); }
      for (const r of batch.rows) {
        s.add(`${r.table}:${String((r.data as { id: string }).id)}`);
        if (r.seq > maxSeq) maxSeq = r.seq;
      }
      return { ackedSeq: maxSeq };
    },
  };
  return { transport, batches, seen };
}

describe('push worker', () => {
  it('hydrates outbox rows with the full source record', () => {
    insertAudit('a');
    const rows = collectBatch(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ table: 'audit_log', op: 'INSERT' });
    expect((rows[0]!.data as { id: string }).id).toBe('a');
  });

  it('pushes pending rows, acks them, and is a no-op when caught up', async () => {
    insertAudit('a'); insertAudit('b'); insertAudit('c');
    const central = fakeCentral();
    const r1 = await pushOnce(db, 'shop-osu', central.transport);
    expect(r1.pushed).toBe(3);
    expect(unacked()).toBe(0);
    expect(central.seen.get('shop-osu')?.size).toBe(3);

    const r2 = await pushOnce(db, 'shop-osu', central.transport);
    expect(r2).toEqual({ pushed: 0, ackedSeq: null });
    expect(central.batches).toHaveLength(1); // nothing sent the second time
  });

  it('does not ack when the transport fails; a later run drains', async () => {
    insertAudit('a'); insertAudit('b');
    const failing: SyncTransport = { send: () => Promise.reject(new Error('offline')) };
    await expect(pushOnce(db, 's', failing)).rejects.toThrow('offline');
    expect(unacked()).toBe(2); // still pending

    const central = fakeCentral();
    await pushOnce(db, 's', central.transport);
    expect(unacked()).toBe(0);
  });

  it('records push state for the health banner', async () => {
    insertAudit('a');
    const central = fakeCentral();
    await pushOnce(db, 's', central.transport);
    const acked = db.prepare("SELECT value FROM sync_state WHERE key='push_last_acked_seq'").get() as { value: string } | undefined;
    expect(Number(acked?.value)).toBeGreaterThan(0);
    expect(db.prepare("SELECT value FROM sync_state WHERE key='last_push_at'").get()).toBeDefined();
  });

  it('re-sending a batch is idempotent on the central side', async () => {
    insertAudit('a');
    const central = fakeCentral();
    const batch: PushBatch = { shopId: 's', rows: collectBatch(db) };
    await central.transport.send(batch);
    await central.transport.send(batch); // duplicate delivery
    expect(central.seen.get('s')?.size).toBe(1); // no double-count
  });

  it('clears the queue when a pending row has no source (no wedge)', async () => {
    // A phantom outbox entry whose source row does not exist.
    db.prepare("INSERT INTO sync_outbox (table_name, row_pk, op) VALUES ('audit_log','ghost','INSERT')").run();
    const transport: SyncTransport = { send: vi.fn(() => Promise.resolve({ ackedSeq: 0 })) };
    const res = await pushOnce(db, 's', transport);
    expect(res.pushed).toBe(0);
    expect(unacked()).toBe(0);            // phantom acked, queue not wedged
    expect(transport.send).not.toHaveBeenCalled();
  });
});

describe('debt collection sync (migration 0060)', () => {
  const W = 'dev-counter-1';

  function setupCustomer(): void {
    db.prepare(
      `INSERT INTO customers (id, display_name, phone, customer_type,
        current_balance_pesewas, credit_limit_pesewas, blocked,
        empties_owed_count, created_by, updated_by, device_id)
        VALUES ('cu-debt', 'Ama Debtor', '+233555000401', 'WALK_IN_REGULAR', 5000, 100000, 0, 0, ?, ?, 'host')`,
    ).run(W, W);
    db.prepare('DELETE FROM sync_outbox').run(); // only what the debt rows enqueue
  }

  /** Mirrors supabase/functions/ingest: rejects rows without an id or with an
   *  op other than INSERT/UPDATE, then upserts on (shop, table, row id) so the
   *  latest pushed state of a row wins. */
  function ingestLikeCentral() {
    const store = new Map<string, { op: string; data: Record<string, unknown> }>();
    let maxSeq = 0;
    const transport: SyncTransport = {
      async send(batch) {
        for (const r of batch.rows) {
          const id = (r.data as { id?: unknown }).id;
          if (id == null || (r.op !== 'INSERT' && r.op !== 'UPDATE')) throw new Error('malformed row');
          store.set(`${batch.shopId}:${r.table}:${String(id)}`, { op: r.op, data: r.data });
          if (r.seq > maxSeq) maxSeq = r.seq;
        }
        return { ackedSeq: maxSeq };
      },
    };
    return { transport, store };
  }

  it('lists both tables as synced and mutable', () => {
    for (const t of ['customer_debt_followups', 'customer_payment_promises'] as const) {
      expect(SYNCED_EVENT_TABLES).toContain(t);
      expect(MUTABLE_EVENT_TABLES).toContain(t);
    }
  });

  it('pushes a follow-up and a promise status change, and central keeps the latest state', async () => {
    setupCustomer();
    db.prepare(
      `INSERT INTO customer_debt_followups (id, customer_id, contact_method, outcome, notes,
         next_follow_up_at, created_by, device_id)
       VALUES ('fu-1', 'cu-debt', 'CALL', 'PROMISED_TO_PAY', 'Will pay Friday', '2026-12-20', ?, 'host')`,
    ).run(W);
    db.prepare(
      `INSERT INTO customer_payment_promises (id, customer_id, promised_amount_pesewas,
         promise_due_date, created_by, updated_by, device_id)
       VALUES ('pr-1', 'cu-debt', 5000, '2026-12-20', ?, ?, 'host')`,
    ).run(W, W);

    const queued = db.prepare('SELECT table_name, row_pk, op FROM sync_outbox ORDER BY seq').all();
    expect(queued).toEqual([
      { table_name: 'customer_debt_followups', row_pk: 'fu-1', op: 'INSERT' },
      { table_name: 'customer_payment_promises', row_pk: 'pr-1', op: 'INSERT' },
    ]);

    const central = ingestLikeCentral();
    await pushOnce(db, 'shop-osu', central.transport);
    expect(central.store.get('shop-osu:customer_debt_followups:fu-1')?.data).toMatchObject({
      contact_method: 'CALL', outcome: 'PROMISED_TO_PAY', next_follow_up_at: '2026-12-20',
    });
    expect(central.store.get('shop-osu:customer_payment_promises:pr-1')?.data).toMatchObject({ status: 'OPEN' });

    // The system settles the promise (BROKEN after its date): the update syncs too.
    db.prepare(
      `UPDATE customer_payment_promises SET status = 'BROKEN', updated_by = 'sys-system',
         updated_at = '2026-12-21T00:00:00.000Z' WHERE id = 'pr-1'`,
    ).run();
    expect(unacked()).toBe(1);
    const r = await pushOnce(db, 'shop-osu', central.transport);
    expect(r.pushed).toBe(1);
    expect(unacked()).toBe(0);
    const promise = central.store.get('shop-osu:customer_payment_promises:pr-1');
    expect(promise?.op).toBe('UPDATE');
    expect(promise?.data).toMatchObject({ status: 'BROKEN', updated_by: 'sys-system' });
    expect(central.store.size).toBe(2); // upserted, not duplicated
  });
});
