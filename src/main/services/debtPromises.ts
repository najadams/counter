// Payment promises settle themselves.
//
// A promise is KEPT once the customer has paid at least the promised amount
// since it was made, or has nothing left to owe. A promise still OPEN after its
// date is BROKEN, and a sale left PROMISED by it goes back to CURRENT so the
// collection list shows it overdue again. Nobody has to tidy these by hand.
//
// Kept apart from debtCollection.ts so customerCredit.ts can call it from
// inside the payment transaction without an import cycle.

import type { Database as DB } from 'better-sqlite3';
import { logAudit } from '../db/audit.js';
import { SYSTEM_WORKER_ID } from '../../shared/lib/constants.js';

interface OpenPromise {
  id: string;
  saleId: string | null;
  amount: number;
  createdAt: string;
}

/** Sales left PROMISED by a promise that is no longer open go back to CURRENT,
 *  unless another open promise still covers them. */
function releasePromisedSale(db: DB, saleId: string | null, workerId: string, now: string): void {
  if (!saleId) return;
  db.prepare(
    `UPDATE sales
        SET debt_status = 'CURRENT', debt_status_updated_at = ?, debt_status_updated_by = ?,
            updated_at = ?, updated_by = ?
      WHERE id = ? AND debt_status = 'PROMISED'
        AND NOT EXISTS (SELECT 1 FROM customer_payment_promises p
                         WHERE p.sale_id = sales.id AND p.status = 'OPEN')`,
  ).run(now, workerId, now, workerId, saleId);
}

/**
 * Called inside recordCustomerPayment's transaction, after the payment and its
 * allocations are written. Marks every OPEN promise of this customer KEPT when
 * the payments since it was made reach its amount, or the customer owes nothing.
 * A part payment leaves it OPEN. Returns the ids it kept.
 */
export function settlePromisesForPayment(
  db: DB,
  input: { customerId: string; paymentId: string; workerId: string; deviceId: string },
): string[] {
  const open = db.prepare(
    `SELECT id, sale_id AS saleId, promised_amount_pesewas AS amount, created_at AS createdAt
       FROM customer_payment_promises
      WHERE customer_id = ? AND status = 'OPEN'
      ORDER BY promise_due_date, created_at`,
  ).all(input.customerId) as OpenPromise[];
  if (open.length === 0) return [];

  const owes = (db.prepare('SELECT current_balance_pesewas AS b FROM customers WHERE id = ?')
    .get(input.customerId) as { b: number } | undefined)?.b ?? 0;
  const paidSince = db.prepare(
    `SELECT COALESCE(SUM(amount_pesewas), 0) AS paid
       FROM customer_payments
      WHERE customer_id = ? AND received_at >= ?`,
  );

  const now = new Date().toISOString();
  const kept: string[] = [];
  for (const p of open) {
    const paid = (paidSince.get(input.customerId, p.createdAt) as { paid: number }).paid;
    if (paid < p.amount && owes > 0) continue;
    db.prepare(
      `UPDATE customer_payment_promises
          SET status = 'KEPT', fulfilled_payment_id = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND status = 'OPEN'`,
    ).run(input.paymentId, now, input.workerId, p.id);
    releasePromisedSale(db, p.saleId, input.workerId, now);
    logAudit(db, {
      workerId: input.workerId,
      action: 'PAYMENT_PROMISE_KEPT',
      entityType: 'customer_payment_promises',
      entityId: p.id,
      afterValue: { paymentId: input.paymentId, promisedAmountPesewas: p.amount, paidSincePesewas: paid },
      deviceId: input.deviceId,
    });
    kept.push(p.id);
  }
  return kept;
}

/**
 * Marks OPEN promises whose date has passed (before `now`'s UTC day) as BROKEN
 * and puts their sales back to CURRENT. Safe to run any number of times; runs
 * at boot and whenever the collection list loads. Audited as the SYSTEM worker.
 */
export function expireBrokenPromises(db: DB, deviceId: string, now = new Date()): string[] {
  const today = now.toISOString().slice(0, 10);
  const stamp = now.toISOString();
  const due = db.prepare(
    `SELECT id, sale_id AS saleId, customer_id AS customerId,
            promised_amount_pesewas AS amount, promise_due_date AS dueDate
       FROM customer_payment_promises
      WHERE status = 'OPEN' AND promise_due_date < ?`,
  ).all(today) as Array<{ id: string; saleId: string | null; customerId: string; amount: number; dueDate: string }>;
  if (due.length === 0) return [];

  db.transaction(() => {
    for (const p of due) {
      db.prepare(
        `UPDATE customer_payment_promises
            SET status = 'BROKEN', updated_at = ?, updated_by = ?
          WHERE id = ? AND status = 'OPEN'`,
      ).run(stamp, SYSTEM_WORKER_ID, p.id);
      releasePromisedSale(db, p.saleId, SYSTEM_WORKER_ID, stamp);
      logAudit(db, {
        workerId: SYSTEM_WORKER_ID,
        action: 'PAYMENT_PROMISE_BROKEN',
        entityType: 'customer_payment_promises',
        entityId: p.id,
        afterValue: { customerId: p.customerId, saleId: p.saleId, promisedAmountPesewas: p.amount, promiseDueDate: p.dueDate },
        deviceId,
      });
    }
  })();
  return due.map((p) => p.id);
}
