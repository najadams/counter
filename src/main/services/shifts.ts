// shift service: open, close (blind two-step), and query.
//
// Invariant 9 (blind cash count) is enforced as a two-step close:
//   1. submitClosingCount(shiftId, countedPesewas) — writes counted only.
//   2. computeAndCloseShift(shiftId) — computes expected, fills variance,
//      finalises the shift row.
// computeAndCloseShift will refuse to run unless step 1 happened first.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { logAudit } from '../db/audit.js';
import { isLedgerPostingEnabled, mappedFinancialAccount, postShiftVarianceIfActive } from './ledger.js';
import { assertNoPendingVoidRequestsForShift } from './voids.js';
import { cashFromSales, cashMovedNet, cashRefunded } from './drawerCash.js';
import { maybeOpenTillVarianceCase } from './varianceCases.js';

export interface OpenShiftInput {
  workerId: string;
  locationId: string;
  shiftType: 'COUNTER' | 'ROUTE';
  openingCashPesewas: number;
  deviceId: string;
}

export interface OpenShiftResult {
  shiftId: string;
  cashCountId: string;
}

export interface ShiftSummary {
  id: string;
  workerId: string;
  locationId: string;
  openedAt: string;
  closedAt: string | null;
  shiftType: string;
  openingCashPesewas: number;
  totalSalesPesewas: number;
}

/**
 * Open a shift. Inserts:
 *   - shifts row (closed_at = NULL)
 *   - cash_counts row with count_type = SHIFT_OPEN, counted = opening cash
 * In one transaction. Audits SHIFT_OPENED.
 *
 * Rejects if the worker already has an open shift (DB-level unique partial
 * index also enforces this as a safety net).
 */
export function openShift(db: DB, input: OpenShiftInput): OpenShiftResult {
  if (!Number.isInteger(input.openingCashPesewas) || input.openingCashPesewas < 0) {
    throw new Error(
      `openShift: openingCashPesewas must be a non-negative integer, got ${input.openingCashPesewas}`,
    );
  }

  const existingOpen = db
    .prepare(
      `SELECT id FROM shifts
         WHERE worker_id = ? AND closed_at IS NULL
         LIMIT 1`,
    )
    .get(input.workerId) as { id: string } | undefined;
  if (existingOpen) {
    throw new Error(
      `openShift: worker already has an open shift (${existingOpen.id})`,
    );
  }

  const shiftId = `sh-${uuidv4()}`;
  const cashCountId = `cc-${uuidv4()}`;
  const now = new Date().toISOString();
  const tillAccountId = isLedgerPostingEnabled(db, input.locationId)
    ? mappedFinancialAccount(db, input.locationId, 'CASH', 'IN').financialAccountId
    : null;
  if (tillAccountId) {
    const busy = db.prepare(
      `SELECT id FROM shifts
        WHERE financial_account_id = ? AND closed_at IS NULL LIMIT 1`,
    ).get(tillAccountId) as { id: string } | undefined;
    if (busy) {
      throw new Error(`openShift: the selected physical till is already used by shift ${busy.id}`);
    }
  }

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO shifts (
         id, worker_id, location_id, opened_at, shift_type,
         opening_cash_pesewas, financial_account_id,
         created_by, updated_by, device_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      shiftId,
      input.workerId,
      input.locationId,
      now,
      input.shiftType,
      input.openingCashPesewas,
      tillAccountId,
      input.workerId,
      input.workerId,
      input.deviceId,
    );

    db.prepare(
      `INSERT INTO cash_counts (
         id, shift_id, location_id, worker_id, count_type, counted_pesewas,
         created_by, updated_by, device_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      cashCountId,
      shiftId,
      input.locationId,
      input.workerId,
      'SHIFT_OPEN',
      input.openingCashPesewas,
      input.workerId,
      input.workerId,
      input.deviceId,
    );

    logAudit(db, {
      workerId: input.workerId,
      action: 'SHIFT_OPENED',
      entityType: 'shifts',
      entityId: shiftId,
      afterValue: {
        workerId: input.workerId,
        locationId: input.locationId,
        openingCashPesewas: input.openingCashPesewas,
        shiftType: input.shiftType,
      },
      deviceId: input.deviceId,
    });
  });

  tx();
  return { shiftId, cashCountId };
}

/** Get the open shift for a worker, or null. */
export function getOpenShift(db: DB, workerId: string): ShiftSummary | null {
  const row = db
    .prepare(
      `SELECT id, worker_id AS workerId, location_id AS locationId,
              opened_at AS openedAt, closed_at AS closedAt,
              shift_type AS shiftType,
              opening_cash_pesewas AS openingCashPesewas,
              total_sales_pesewas AS totalSalesPesewas
         FROM shifts
         WHERE worker_id = ? AND closed_at IS NULL
         LIMIT 1`,
    )
    .get(workerId) as ShiftSummary | undefined;
  return row ?? null;
}

/**
 * Step 1 of close: worker enters their counted amount. Saved to a
 * cash_counts row with count_type = SHIFT_CLOSE, expected/variance NULL.
 * The follow-up computeAndCloseShift() reads this row, computes expected,
 * and updates it.
 *
 * Rejects if a SHIFT_CLOSE count already exists for this shift.
 */
export function submitClosingCount(
  db: DB,
  shiftId: string,
  countedPesewas: number,
  workerId: string,
  deviceId: string,
): { cashCountId: string } {
  if (!Number.isInteger(countedPesewas) || countedPesewas < 0) {
    throw new Error(
      `submitClosingCount: countedPesewas must be a non-negative integer, got ${countedPesewas}`,
    );
  }

  const shift = db
    .prepare(
      `SELECT id, location_id, closed_at FROM shifts WHERE id = ?`,
    )
    .get(shiftId) as
    | { id: string; location_id: string; closed_at: string | null }
    | undefined;
  if (!shift) throw new Error(`submitClosingCount: shift ${shiftId} not found`);
  if (shift.closed_at) throw new Error(`submitClosingCount: shift already closed`);
  assertNoPendingVoidRequestsForShift(db, shiftId);

  const existing = db
    .prepare(
      `SELECT id FROM cash_counts
         WHERE shift_id = ? AND count_type = 'SHIFT_CLOSE' LIMIT 1`,
    )
    .get(shiftId) as { id: string } | undefined;
  if (existing) {
    throw new Error(
      `submitClosingCount: closing count already submitted for this shift`,
    );
  }

  const cashCountId = `cc-${uuidv4()}`;
  db.prepare(
    `INSERT INTO cash_counts (
       id, shift_id, location_id, worker_id, count_type, counted_pesewas,
       created_by, updated_by, device_id
     ) VALUES (?, ?, ?, ?, 'SHIFT_CLOSE', ?, ?, ?, ?)`,
  ).run(cashCountId, shiftId, shift.location_id, workerId, countedPesewas, workerId, workerId, deviceId);

  return { cashCountId };
}

/**
 * Cash the books expect in the drawer at the end of a shift:
 *   opening + cash sales + cash debt payments - cash refunds - drops
 *   - petty cash - cash tax + money moved in less moved out.
 *   (Cash sales, refunds and money moves: drawerCash.ts.)
 *
 * Extracted so the owner close-out can show the same number the close will
 * reconcile against — a preview computed any other way would disagree with
 * the variance it produces.
 */
export function expectedCashForShift(
  db: DB,
  shiftId: string,
  openingCashPesewas: number,
): number {
  // CASH tenders this drawer took from sales (a split sale counts only its
  // cash part), and cash it paid back to customers. See drawerCash.ts for
  // how voids are counted.
  const cashSales = cashFromSales(db, shiftId);
  const refunds = cashRefunded(db, shiftId);

  const cashDropsRow = db
    .prepare(
      `SELECT COALESCE(SUM(counted_pesewas), 0) AS total
         FROM cash_counts
         WHERE shift_id = ? AND count_type = 'CASH_DROP'`,
    )
    .get(shiftId) as { total: number };

  // Petty cash expenses paid out of the till during this shift.
  const expensesRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
         FROM petty_cash_expenses
         WHERE shift_id = ?`,
    )
    .get(shiftId) as { total: number };

  const taxPaymentsCashRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
         FROM tax_payments
        WHERE shift_id = ? AND payment_method = 'CASH'`,
    )
    .get(shiftId) as { total: number };

  // Cash brought into the till by customers paying down credit during the
  // shift. customer_payments.payment_method = 'CASH' is real cash received;
  // RETURN_CREDIT (synthetic, from customerReturns) and MOMO_*/BANK_TRANSFER
  // don't touch the till and are filtered out.
  const debtPaymentsCashRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
         FROM customer_payments
         WHERE shift_id = ? AND payment_method = 'CASH'`,
    )
    .get(shiftId) as { total: number };

  const expected =
    openingCashPesewas
    + cashSales
    + debtPaymentsCashRow.total
    - refunds
    - cashDropsRow.total
    - expensesRow.total
    - taxPaymentsCashRow.total
    + cashMovedNet(db, shiftId);
  return expected;
}

export interface CloseShiftResult {
  shiftId: string;
  countedPesewas: number;
  expectedPesewas: number;
  variancePesewas: number;
  totalSalesPesewas: number;
  totalBreakageValuePesewas: number;
  /** True when nobody counted: `counted` is only a copy of `expected`. */
  uncounted: boolean;
}

/**
 * Step 2 of close: compute expected cash (expectedCashForShift), write the
 * variance, finalize the shift.
 *
 * Audits SHIFT_CLOSED with full reconciliation snapshot.
 *
 * `allowUncounted` is only for the automatic close (autoCloseShifts.ts). With
 * no count submitted, the shift row takes the expected figure (its CHECK wants
 * one) and is marked closed_uncounted; no cash_counts row is made up, and
 * reports must not read its zero variance as "counted and right".
 */
export function computeAndCloseShift(
  db: DB,
  shiftId: string,
  workerId: string,
  deviceId: string,
  opts: { allowUncounted?: boolean } = {},
): CloseShiftResult {
  const shift = db
    .prepare(
      `SELECT id, location_id, worker_id, opening_cash_pesewas, closed_at FROM shifts WHERE id = ?`,
    )
    .get(shiftId) as
    | { id: string; location_id: string; worker_id: string; opening_cash_pesewas: number; closed_at: string | null }
    | undefined;
  if (!shift) throw new Error(`computeAndCloseShift: shift ${shiftId} not found`);
  if (shift.closed_at) throw new Error(`computeAndCloseShift: shift already closed`);
  assertNoPendingVoidRequestsForShift(db, shiftId);

  const closeCount = db
    .prepare(
      `SELECT id, counted_pesewas, expected_pesewas
         FROM cash_counts
         WHERE shift_id = ? AND count_type = 'SHIFT_CLOSE'
         LIMIT 1`,
    )
    .get(shiftId) as
    | { id: string; counted_pesewas: number; expected_pesewas: number | null }
    | undefined;
  if (!closeCount && !opts.allowUncounted) {
    throw new Error(
      `computeAndCloseShift: closing count not yet submitted (call submitClosingCount first)`,
    );
  }
  if (closeCount && closeCount.expected_pesewas !== null) {
    throw new Error(
      `computeAndCloseShift: shift already reconciled — cannot recompute`,
    );
  }

  const expected = expectedCashForShift(db, shiftId, shift.opening_cash_pesewas);
  const uncounted = !closeCount;
  const counted = closeCount?.counted_pesewas ?? expected;
  const variance = counted - expected;

  // Total breakage value during this shift (negative pesewas in stock_movements).
  const breakageRow = db
    .prepare(
      `SELECT COALESCE(SUM(-total_value_pesewas), 0) AS total
         FROM stock_movements
         WHERE shift_id = ? AND reason_code = 'BREAKAGE'`,
    )
    .get(shiftId) as { total: number };

  // Total sales (all payment methods) during this shift.
  const allSalesRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_pesewas), 0) AS total
         FROM sales WHERE shift_id = ? AND voided = 0`,
    )
    .get(shiftId) as { total: number };

  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    // Update the cash_counts row with expected + variance.
    if (closeCount) db.prepare(
      `UPDATE cash_counts
          SET expected_pesewas = ?, variance_pesewas = ?, updated_at = ?
          WHERE id = ?`,
    ).run(expected, variance, now, closeCount.id);

    // Finalize the shift row.
    db.prepare(
      `UPDATE shifts
          SET closed_at = ?,
              closing_cash_counted_pesewas = ?,
              closing_cash_expected_pesewas = ?,
              cash_variance_pesewas = ?,
              closed_uncounted = ?,
              total_sales_pesewas = ?,
              total_breakage_value_pesewas = ?,
              updated_at = ?,
              updated_by = ?
          WHERE id = ?`,
    ).run(
      now,
      counted,
      expected,
      variance,
      uncounted ? 1 : 0,
      allSalesRow.total,
      breakageRow.total,
      now,
      workerId,
      shiftId,
    );

    logAudit(db, {
      workerId,
      action: uncounted ? 'SHIFT_CLOSED_UNCOUNTED' : 'SHIFT_CLOSED',
      entityType: 'shifts',
      entityId: shiftId,
      afterValue: {
        countedPesewas: uncounted ? null : counted,
        expectedPesewas: expected,
        variancePesewas: uncounted ? null : variance,
        totalSalesPesewas: allSalesRow.total,
        totalBreakageValuePesewas: breakageRow.total,
      },
      deviceId,
    });

    if (uncounted) return;
    const adjustmentJournalEntryId = postShiftVarianceIfActive(db, {
      shiftId, countedPesewas: counted, variancePesewas: variance,
      occurredAt: now, actorWorkerId: workerId, deviceId,
    });
    maybeOpenTillVarianceCase(db, {
      adjustmentJournalEntryId,
      shiftId,
      locationId: shift.location_id,
      shiftWorkerId: shift.worker_id,
      expectedPesewas: expected,
      countedPesewas: counted,
      variancePesewas: variance,
      actorWorkerId: workerId,
      deviceId,
      detectedAt: now,
    });
  });

  tx();

  return {
    shiftId,
    countedPesewas: counted,
    expectedPesewas: expected,
    variancePesewas: variance,
    totalSalesPesewas: allSalesRow.total,
    totalBreakageValuePesewas: breakageRow.total,
    uncounted,
  };
}

// --- owner close-out of abandoned shifts ---------------------------------
//
// A shift left open overnight blocks the day from being sealed, and the
// cashier who opened it may be long gone. sealDay() refuses on purpose: an
// open shift means no blind count has happened, and sealing would lock the
// day while cash evidence is still missing.
//
// The answer is not to let the seal skip the count — that would quietly
// destroy the control. It is to let an OWNER perform the count themselves.
// The money path is identical to a normal close: the owner enters what is
// actually in the drawer, expected is computed the same way, and the variance
// lands in the same place. What differs is who counted, which is recorded on
// the cash count (supervisor_id + notes) and in the audit log, so a variance
// is never silently attributed to a cashier who never counted.

const OWNER_CLOSE_ROLES = new Set(['OWNER', 'FOUNDER']);

function requireOwnerActor(db: DB, actorId: string): string {
  const w = db
    .prepare('SELECT role, active, deleted_at, terminated_at FROM workers WHERE id = ?')
    .get(actorId) as
    | { role: string; active: number; deleted_at: string | null; terminated_at: string | null }
    | undefined;
  if (!w || w.active !== 1 || w.deleted_at || w.terminated_at) {
    throw new Error('actor worker not found or inactive');
  }
  if (!OWNER_CLOSE_ROLES.has(w.role)) {
    throw new Error(`closing another worker's shift requires OWNER or FOUNDER — your role is ${w.role}`);
  }
  return w.role;
}

export interface OpenShiftRow {
  shiftId: string;
  workerId: string;
  workerName: string;
  openedAt: string;
  shiftType: string;
  openingCashPesewas: number;
  /** Cash the books expect in the drawer (expectedCashForShift). */
  expectedPesewas: number;
}

/** Every shift still open at this location on or before `businessDate`. */
export function listOpenShiftsOnOrBefore(
  db: DB,
  locationId: string,
  businessDate: string,
): OpenShiftRow[] {
  const rows = db.prepare(
    `SELECT s.id AS shiftId, s.worker_id AS workerId, w.full_name AS workerName,
            s.opened_at AS openedAt, s.shift_type AS shiftType,
            s.opening_cash_pesewas AS openingCashPesewas
       FROM shifts s
       JOIN workers w ON w.id = s.worker_id
      WHERE s.location_id = ? AND date(s.opened_at) <= ? AND s.closed_at IS NULL
      ORDER BY s.opened_at ASC`,
  ).all(locationId, businessDate) as Array<Omit<OpenShiftRow, 'expectedPesewas'>>;

  return rows.map((row) => ({
    ...row,
    expectedPesewas: expectedCashForShift(db, row.shiftId, row.openingCashPesewas),
  }));
}

export interface OwnerCloseShiftInput {
  shiftId: string;
  /** What the owner actually found in the drawer, in pesewas. */
  countedPesewas: number;
  /** Why the owner is closing someone else's shift. Required, audited. */
  reason: string;
  actorWorkerId: string;
  deviceId: string;
}

/**
 * Close a shift on behalf of the worker who opened it. OWNER/FOUNDER only.
 * Runs the same two-step close as the cashier's own flow, so expected and
 * variance are computed identically.
 */
export function ownerCloseShift(db: DB, input: OwnerCloseShiftInput): CloseShiftResult {
  requireOwnerActor(db, input.actorWorkerId);
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new Error('ownerCloseShift: a reason is required to close another worker\'s shift');
  }

  const shift = db.prepare(
    `SELECT id, worker_id AS workerId, opened_at AS openedAt, closed_at AS closedAt
       FROM shifts WHERE id = ?`,
  ).get(input.shiftId) as
    | { id: string; workerId: string; openedAt: string; closedAt: string | null }
    | undefined;
  if (!shift) throw new Error(`ownerCloseShift: shift ${input.shiftId} not found`);
  if (shift.closedAt) throw new Error('ownerCloseShift: shift already closed');

  const run = db.transaction((): CloseShiftResult => {
    const { cashCountId } = submitClosingCount(
      db, input.shiftId, input.countedPesewas, input.actorWorkerId, input.deviceId,
    );
    // Mark on the count itself that the owner did this, not the cashier.
    db.prepare(
      `UPDATE cash_counts SET supervisor_id = ?, notes = ? WHERE id = ?`,
    ).run(input.actorWorkerId, `Closed by owner: ${reason}`, cashCountId);

    const closed = computeAndCloseShift(
      db, input.shiftId, input.actorWorkerId, input.deviceId,
    );

    logAudit(db, {
      workerId: input.actorWorkerId,
      action: 'SHIFT_FORCE_CLOSED',
      entityType: 'shifts',
      entityId: input.shiftId,
      afterValue: {
        openedByWorkerId: shift.workerId,
        openedAt: shift.openedAt,
        countedPesewas: closed.countedPesewas,
        expectedPesewas: closed.expectedPesewas,
        variancePesewas: closed.variancePesewas,
        reason,
      },
      deviceId: input.deviceId,
    });

    return closed;
  });

  return run();
}
