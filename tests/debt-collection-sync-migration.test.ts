// Migration 0060 on a till that already logged follow-ups and promises under
// 0040: the existing rows are queued once, so the central store gets the
// shop's whole collection history, not only what happens after the upgrade.
import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../src/main/db/migrations';
import { runSeed } from '../src/main/db/seed';

it('queues follow-ups and promises written before 0060, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counter-before-60-'));
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    for (const file of fs.readdirSync('migrations')) {
      if (file.endsWith('.sql') && file < '0060') fs.copyFileSync(path.join('migrations', file), path.join(dir, file));
    }
    runMigrations(db, dir);
    runSeed(db, { includeDevFixtures: true });
    const W = 'dev-counter-1';
    db.prepare(
      `INSERT INTO customers (id, display_name, phone, customer_type,
        current_balance_pesewas, credit_limit_pesewas, blocked,
        empties_owed_count, created_by, updated_by, device_id)
        VALUES ('cu-old', 'Kofi Owes', '+233555000402', 'WALK_IN_REGULAR', 0, 100000, 0, 0, ?, ?, 'host')`,
    ).run(W, W);
    db.prepare(
      `INSERT INTO customer_debt_followups (id, customer_id, contact_method, outcome, created_by, device_id)
       VALUES ('fu-old', 'cu-old', 'VISIT', 'NO_ANSWER', ?, 'host')`,
    ).run(W);
    db.prepare(
      `INSERT INTO customer_payment_promises (id, customer_id, promised_amount_pesewas, promise_due_date,
         status, created_by, updated_by, device_id)
       VALUES ('pr-old', 'cu-old', 2000, '2026-12-01', 'KEPT', ?, ?, 'host')`,
    ).run(W, W);
    const debtQueued = () => db.prepare(
      `SELECT table_name, row_pk, op FROM sync_outbox
        WHERE table_name IN ('customer_debt_followups','customer_payment_promises') ORDER BY seq`,
    ).all();
    expect(debtQueued()).toEqual([]);

    expect(runMigrations(db, path.resolve('migrations')).applied[0]).toBe('0060_debt_collection_sync.sql');
    expect(debtQueued()).toEqual([
      { table_name: 'customer_debt_followups', row_pk: 'fu-old', op: 'INSERT' },
      { table_name: 'customer_payment_promises', row_pk: 'pr-old', op: 'INSERT' },
    ]);
    expect(runMigrations(db, path.resolve('migrations')).applied).toEqual([]);
    expect(debtQueued()).toHaveLength(2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
