// Owners, founders and supervisors act directly: a void, an edit or a stock
// delivery they enter takes effect at once, with no second person approving
// it first. Cashiers keep the request-and-approve flow.
//
// An owner's own action needs nobody else's eyes. A supervisor's goes on the
// owner's to-check list (senior_direct_actions, migration 0058) until an owner
// or founder marks it checked: the approval comes after the fact, so it is
// never hidden. A cashier's edit of one of their own sales goes on the same
// list (correctSale.ts: quantities only).
//
// A direct void or delivery is still recorded as its usual request, approved
// in the same step by the person who entered it, so every report, sync row
// and audit trail that reads requests keeps working unchanged.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { logAudit } from '../db/audit.js';
import { DEFAULT_LOCATION_ID } from '../../shared/lib/constants.js';
import {
  createSaleVoidRequest, reviewSaleVoidRequest, type SaleVoidRequestDetail,
} from './voids.js';
import {
  createStockReceiptRequest, reviewStockReceiptRequest,
  type StockReceiptRequestDetail, type StockReceiptRequestInput,
} from './stockReceiptRequests.js';

const SENIOR_ROLES = new Set(['SUPERVISOR', 'OWNER', 'FOUNDER']);
const OWNER_ROLES = new Set(['OWNER', 'FOUNDER']);

export type DirectActionKind = 'SALE_VOID' | 'SALE_EDIT' | 'SALE_PRICE' | 'STOCK_RECEIPT' | 'SHIFT_AUTO_CLOSED'
  | 'CASH_MOVED' | 'DEPOSIT_SETTLED';

export interface DirectActionRow {
  id: string;
  kind: DirectActionKind;
  entityId: string;
  saleId: string | null;
  workerId: string;
  workerName: string;
  summary: string;
  amountPesewas: number;
  reason: string | null;
  createdAt: string;
  checkedBy: string | null;
  checkedByName: string | null;
  checkedAt: string | null;
}

function roleOf(db: DB, workerId: string): string | null {
  const row = db.prepare(
    'SELECT role FROM workers WHERE id = ? AND active = 1 AND deleted_at IS NULL AND terminated_at IS NULL',
  ).get(workerId) as { role: string } | undefined;
  return row?.role ?? null;
}

export function isSeniorWorker(db: DB, workerId: string): boolean {
  const role = roleOf(db, workerId);
  return role != null && SENIOR_ROLES.has(role);
}

/** Puts a supervisor's direct action on the owner's list. Owners' and
 *  founders' own actions aren't listed. Call inside the action's transaction. */
export function recordDirectAction(db: DB, input: {
  kind: DirectActionKind;
  entityId: string;
  saleId?: string | null;
  workerId: string;
  locationId: string;
  summary: string;
  amountPesewas: number;
  reason?: string | null;
  deviceId: string;
}): void {
  // A supervisor's direct action, and a cashier's own edit of a sale, wait for
  // the owner to check them. An owner's or founder's don't.
  const role = roleOf(db, input.workerId);
  if (role == null || role === 'OWNER' || role === 'FOUNDER' || role === 'SYSTEM') return;
  if (role !== 'SUPERVISOR' && input.kind !== 'SALE_EDIT') return;
  db.prepare(
    `INSERT INTO senior_direct_actions
       (id, kind, entity_id, sale_id, worker_id, location_id, summary, amount_pesewas, reason, device_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `sda-${uuidv4()}`, input.kind, input.entityId, input.saleId ?? null, input.workerId,
    input.locationId, input.summary, input.amountPesewas, input.reason ?? null, input.deviceId,
  );
}

/**
 * Void request from Recent sales. A cashier's waits for a senior, as before;
 * a senior's is approved by them in the same step and the sale is voided now.
 */
export function submitSaleVoid(db: DB, input: {
  saleId: string;
  reason: string;
  requesterWorkerId: string;
  deviceId: string;
  refundCash?: boolean;
}): SaleVoidRequestDetail {
  if (!isSeniorWorker(db, input.requesterWorkerId)) return createSaleVoidRequest(db, input);
  // Owners and founders void without giving a reason; the record still says
  // who voided it and when. A supervisor's reason goes on the owner's list.
  const role = roleOf(db, input.requesterWorkerId);
  const reason = input.reason.trim() === '' && (role === 'OWNER' || role === 'FOUNDER')
    ? `Voided by ${role === 'OWNER' ? 'owner' : 'founder'}`
    : input.reason;
  return db.transaction(() => {
    const created = createSaleVoidRequest(db, { ...input, reason });
    const voided = reviewSaleVoidRequest(db, {
      requestId: created.id,
      decision: 'APPROVE',
      note: 'Voided directly',
      reviewerWorkerId: input.requesterWorkerId,
      deviceId: input.deviceId,
    }, { direct: true });
    recordDirectAction(db, {
      kind: 'SALE_VOID', entityId: created.id, saleId: created.saleId,
      workerId: input.requesterWorkerId, locationId: created.locationId,
      summary: `Voided sale #${created.saleId.slice(-6)} by ${created.saleWorkerName}`
        + (created.cashRefundPesewas ? `, ${created.cashRefundPesewas} pesewas cash back` : ''),
      amountPesewas: created.totalPesewas,
      reason: created.reason, deviceId: input.deviceId,
    });
    return voided;
  })();
}

/**
 * A delivery from Receive stock. A cashier's waits for a senior, as before; a
 * senior's is posted now. A cost change over 50% still needs the senior to
 * confirm it (allowLargeCostSwing), exactly as on the approval screen.
 */
export function submitStockReceipt(db: DB, input: StockReceiptRequestInput & {
  locationId?: string;
  requesterWorkerId: string;
  deviceId: string;
  allowLargeCostSwing?: boolean;
}): StockReceiptRequestDetail {
  if (!isSeniorWorker(db, input.requesterWorkerId)) return createStockReceiptRequest(db, input);
  return db.transaction(() => {
    const created = createStockReceiptRequest(db, input);
    const posted = reviewStockReceiptRequest(db, {
      requestId: created.id,
      decision: 'APPROVE',
      note: 'Received directly',
      allowLargeCostSwing: input.allowLargeCostSwing === true,
      reviewerWorkerId: input.requesterWorkerId,
      deviceId: input.deviceId,
    }, { direct: true });
    recordDirectAction(db, {
      kind: 'STOCK_RECEIPT', entityId: created.id,
      workerId: input.requesterWorkerId, locationId: input.locationId ?? DEFAULT_LOCATION_ID,
      summary: `Received ${created.lineCount} line(s) from ${created.supplierName ?? 'opening stock'}`
        + (created.supplierInvoiceNumber ? `, invoice ${created.supplierInvoiceNumber}` : '')
        + (posted.costSwingApproved ? ', cost change over 50% confirmed' : ''),
      amountPesewas: posted.totalPayablePesewas,
      reason: created.notes, deviceId: input.deviceId,
    });
    return posted;
  })();
}

const LIST_SQL = `
  SELECT a.id, a.kind, a.entity_id AS entityId, a.sale_id AS saleId,
         a.worker_id AS workerId, w.full_name AS workerName, a.summary,
         a.amount_pesewas AS amountPesewas, a.reason, a.created_at AS createdAt,
         a.checked_by AS checkedBy, c.full_name AS checkedByName, a.checked_at AS checkedAt
    FROM senior_direct_actions a
    JOIN workers w ON w.id = a.worker_id
    LEFT JOIN workers c ON c.id = a.checked_by`;

function requireOwner(db: DB, workerId: string): void {
  const role = roleOf(db, workerId);
  if (!role || !OWNER_ROLES.has(role)) {
    throw new Error("Only an owner or founder can see supervisors' direct actions");
  }
}

export function listDirectActions(db: DB, input: {
  actorWorkerId: string;
  status: 'UNCHECKED' | 'ALL';
  limit?: number;
}): DirectActionRow[] {
  requireOwner(db, input.actorWorkerId);
  const limit = Math.max(1, Math.min(input.limit ?? 100, 250));
  return db.prepare(
    `${LIST_SQL}${input.status === 'UNCHECKED' ? ' WHERE a.checked_at IS NULL' : ''}
      ORDER BY CASE WHEN a.checked_at IS NULL THEN 0 ELSE 1 END, a.created_at DESC LIMIT ?`,
  ).all(limit) as DirectActionRow[];
}

export function uncheckedDirectActionCount(db: DB): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM senior_direct_actions WHERE checked_at IS NULL')
    .get() as { n: number }).n;
}

/** The owner has seen it. Setting it twice is refused; nothing else changes. */
export function checkDirectAction(db: DB, input: {
  id: string;
  actorWorkerId: string;
  deviceId: string;
}): DirectActionRow {
  requireOwner(db, input.actorWorkerId);
  const now = new Date().toISOString();
  db.transaction(() => {
    const result = db.prepare(
      'UPDATE senior_direct_actions SET checked_by = ?, checked_at = ? WHERE id = ? AND checked_at IS NULL',
    ).run(input.actorWorkerId, now, input.id);
    if (result.changes !== 1) throw new Error('That action was already checked, or is not on the list');
    logAudit(db, {
      workerId: input.actorWorkerId, action: 'DIRECT_ACTION_CHECKED',
      entityType: 'senior_direct_actions', entityId: input.id, deviceId: input.deviceId,
    });
  })();
  return db.prepare(`${LIST_SQL} WHERE a.id = ?`).get(input.id) as DirectActionRow;
}
