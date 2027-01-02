// Cash an owner pays out of a till, or puts into it, while a shift is open:
// suppliers, costs, bills, equipment, loans, their own money.
//
// The books take that cash out of the till at once, so the drawer of the shift
// that is open on it has to follow (drawerCash.ts). Otherwise the cashier looks
// short at close for money the owner paid out.
//
// Once the books run, a shift is tied to its till. Before that it isn't, so a
// till means the one open shift, and with several open the caller must say which.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { formatMoneyWithCurrency } from '../../shared/lib/money.js';
import type { SupplierCashPlace, TillCashRow } from '../../shared/types/ipc.js';
import { getCurrentExpectedCash } from './cashDrops.js';
import { financialAccount, isLedgerPostingEnabled } from './ledger.js';

const CASH_KINDS = new Set(['TILL', 'SAFE', 'OTHER_CASH']);

/** An account cash can be paid from or into: a till, a safe or a cash box. */
export function cashAccount(db: DB, financialAccountId: string, locationId: string) {
  const account = financialAccount(db, financialAccountId);
  const inTransit = db.prepare('SELECT in_transit FROM financial_accounts WHERE id = ?').pluck().get(account.id) === 1;
  if (account.locationId !== locationId || !CASH_KINDS.has(account.kind) || inTransit) {
    throw new Error("Cash can't be paid from there. Choose a till or a safe.");
  }
  return account;
}

function openShiftOnTill(db: DB, account: { id: string; locationId: string }): string | null {
  if (isLedgerPostingEnabled(db, account.locationId)) {
    return (db.prepare(
      'SELECT id FROM shifts WHERE financial_account_id = ? AND closed_at IS NULL LIMIT 1',
    ).pluck().get(account.id) as string | undefined) ?? null;
  }
  const open = db.prepare('SELECT id FROM shifts WHERE location_id = ? AND closed_at IS NULL LIMIT 2')
    .pluck().all(account.locationId) as string[];
  if (open.length > 1) {
    throw new Error("More than one shift is open, so Counter can't tell which drawer this cash belongs to. Close one first, or record it in Money out on that till.");
  }
  return open[0] ?? null;
}

/**
 * The shift whose drawer a customer's cash goes into: the worker's own, else the
 * one open shift (an owner taking the money at the cashier's till). Null when no
 * shift is open: the cash is then part of what the next shift counts at opening.
 */
export function shiftForCustomerCash(db: DB, workerId: string, locationId: string): string | null {
  const open = db.prepare(
    'SELECT id, worker_id AS workerId FROM shifts WHERE location_id = ? AND closed_at IS NULL',
  ).all(locationId) as Array<{ id: string; workerId: string }>;
  const own = open.find((shift) => shift.workerId === workerId);
  if (own) return own.id;
  if (open.length > 1) {
    throw new Error("More than one shift is open, so Counter can't tell which drawer this cash went into. Record the payment on the till that took it.");
  }
  return open[0]?.id ?? null;
}

/**
 * Tie cash paid from (negative) or into (positive) a till to the shift open on
 * it. Does nothing when no drawer is involved: another kind of account, no open
 * shift, or a payment dated before the shift opened. Call it inside the
 * payment's own transaction; it refuses more cash than the drawer should hold.
 */
export function recordTillCash(db: DB, input: {
  /** Where the cash came from or went; or the shift itself, before the books start. */
  financialAccountId?: string | null;
  shiftId?: string | null;
  amountPesewas: number;
  sourceType: 'SUPPLIER_PAYMENT' | 'BUSINESS_EXPENSE' | 'OBLIGATION_PAYMENT' | 'FIXED_ASSET'
    | 'ASSET_DISPOSAL' | 'LOAN_RECEIPT' | 'OWNER_CONTRIBUTION';
  sourceId: string;
  /** The day (or time) it happened; only the day counts, as forms ask for no time. */
  happenedAt: string;
  actorWorkerId: string;
  deviceId: string;
}): void {
  if (input.amountPesewas === 0) return;
  let shiftId = input.shiftId ?? null;
  if (!shiftId && input.financialAccountId) {
    const account = financialAccount(db, input.financialAccountId);
    if (account.kind === 'TILL') shiftId = openShiftOnTill(db, account);
  }
  if (!shiftId) return;
  const shift = db.prepare('SELECT opened_at AS openedAt, closed_at AS closedAt FROM shifts WHERE id = ?')
    .get(shiftId) as { openedAt: string; closedAt: string | null } | undefined;
  if (!shift || shift.closedAt) throw new Error('That shift is closed. Choose where the cash came from again.');
  const day = input.happenedAt.slice(0, 10);
  if (day < shift.openedAt.slice(0, 10)) return;

  const inDrawer = getCurrentExpectedCash(db, shiftId);
  if (inDrawer + input.amountPesewas < 0) {
    throw new Error(`The till should only hold ${formatMoneyWithCurrency(Math.max(0, inDrawer))}. Choose another place the cash came from.`);
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO till_cash_entries (id, shift_id, amount_pesewas, source_type, source_id, occurred_at, created_by, device_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `tce-${uuidv4()}`, shiftId, input.amountPesewas, input.sourceType, input.sourceId,
    day < now.slice(0, 10) ? `${day}T23:59:59.000Z` : now, input.actorWorkerId, input.deviceId,
  );
}

/** What an owner paid from or put into one shift's drawer, newest first. No names. */
export function listTillCash(db: DB, shiftId: string): TillCashRow[] {
  return db.prepare(
    `SELECT id, amount_pesewas AS amountPesewas, source_type AS sourceType, occurred_at AS occurredAt
       FROM till_cash_entries WHERE shift_id = ? ORDER BY occurred_at DESC, id`,
  ).all(shiftId) as TillCashRow[];
}

/** Where the cash for a supplier can come from, without balances. */
export function supplierCashPlaces(db: DB, locationId: string): SupplierCashPlace[] {
  const shifts = db.prepare(
    `SELECT s.id AS shiftId, s.financial_account_id AS accountId, w.full_name AS workerName
       FROM shifts s JOIN workers w ON w.id = s.worker_id
      WHERE s.location_id = ? AND s.closed_at IS NULL ORDER BY s.opened_at`,
  ).all(locationId) as Array<{ shiftId: string; accountId: string | null; workerName: string }>;
  if (!isLedgerPostingEnabled(db, locationId)) {
    return shifts.map((s) => ({ shiftId: s.shiftId, financialAccountId: null, label: `The till (${s.workerName}'s shift)` }));
  }
  return (db.prepare(
    `SELECT id, name FROM financial_accounts
      WHERE location_id = ? AND active = 1 AND in_transit = 0 AND kind IN ('TILL', 'SAFE', 'OTHER_CASH')
      ORDER BY kind = 'TILL' DESC, name`,
  ).all(locationId) as Array<{ id: string; name: string }>).map((account) => {
    const shift = shifts.find((s) => s.accountId === account.id);
    return {
      shiftId: null, financialAccountId: account.id,
      label: shift ? `${account.name} (${shift.workerName}'s shift)` : account.name,
    };
  });
}
