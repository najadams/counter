// Moving the shop's money from one place to another: till, safe, bank, MoMo.
//
// It is never income or a cost (only a charge is), and it needs the books to be
// started, since balances come from them. Cash going to a bank is ON_THE_WAY
// until someone confirms the deposit: it has left the drawer but isn't in the
// bank, which is exactly where cash can go missing. It stays in the shop's total
// meanwhile, in its own account (financial_accounts.in_transit).
//
// A till with an open shift is limited by what the drawer should hold, and the
// move names that shift so the cashier isn't short for it (drawerCash.ts).
//
// Supervisors move till cash to the safe or a bank, and confirm deposits someone
// else sent; both go on the owner's Staff actions list. Everything else is for
// owners and founders.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { logAudit } from '../db/audit.js';
import { DEFAULT_LOCATION_ID } from '../../shared/lib/constants.js';
import { formatMoneyWithCurrency } from '../../shared/lib/money.js';
import { getCurrentExpectedCash } from './cashDrops.js';
import { recordDirectAction } from './directActions.js';
import {
  LEDGER_CODES, financialAccount, financialAccountBalanceAsOf, postJournal,
  type FinancialAccountKind, type JournalLineInput,
} from './ledger.js';
import { verifyPin } from './workers.js';

export type MoneyMoveStatus = 'DONE' | 'ON_THE_WAY' | 'DEPOSITED' | 'RETURNED';

export interface MoneyMoveRow {
  id: string;
  fromName: string;
  toName: string;
  amountPesewas: number;
  feePesewas: number;
  occurredAt: string;
  carriedBy: string | null;
  reference: string | null;
  notes: string | null;
  status: MoneyMoveStatus;
  movedBy: string;
  movedByName: string;
}

export interface MoneyMovePlace { id: string; name: string; kind: FinancialAccountKind }

const isCash = (kind: FinancialAccountKind) => kind === 'TILL' || kind === 'SAFE' || kind === 'OTHER_CASH';
const clean = (value: string | null | undefined) => value?.trim() || null;

function approver(db: DB, workerId: string, pin: string, deviceId: string): { isOwner: boolean; name: string } {
  const row = db.prepare(
    `SELECT full_name AS name, role FROM workers
      WHERE id = ? AND active = 1 AND deleted_at IS NULL AND terminated_at IS NULL`,
  ).get(workerId) as { name: string; role: string } | undefined;
  if (!row || !['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(row.role)) {
    throw new Error('A supervisor or owner has to approve this.');
  }
  const auth = verifyPin(db, workerId, pin, deviceId);
  if (!auth.ok) {
    throw new Error(auth.reason === 'LOCKED_OUT'
      ? `${row.name}'s PIN is locked after too many wrong tries. Try again later.`
      : 'Wrong PIN. Nothing was changed.');
  }
  return { isOwner: row.role !== 'SUPERVISOR', name: row.name };
}

/** The day the books started, or a refusal: balances don't exist before it. */
function booksStartedOn(db: DB, locationId: string): string {
  const row = db.prepare(
    "SELECT cutover_date AS day FROM financial_cutovers WHERE location_id = ? AND status = 'ACTIVE'",
  ).get(locationId) as { day: string } | undefined;
  if (!row) throw new Error("Start the shop's books first (Reports, Money). Counter can't follow money between places before that.");
  return row.day;
}

/** The shift whose drawer this till is, if one was open at that time. */
function openShiftOn(db: DB, account: { id: string; kind: FinancialAccountKind }, atISO: string): string | null {
  if (account.kind !== 'TILL') return null;
  return (db.prepare(
    'SELECT id FROM shifts WHERE financial_account_id = ? AND closed_at IS NULL AND opened_at <= ? LIMIT 1',
  ).get(account.id, atISO) as { id: string } | undefined)?.id ?? null;
}

function transitAccount(db: DB, locationId: string) {
  const id = db.prepare(
    'SELECT id FROM financial_accounts WHERE location_id = ? AND in_transit = 1 LIMIT 1',
  ).pluck().get(locationId) as string | undefined;
  if (!id) throw new Error('This shop has no place for money on the way.');
  return financialAccount(db, id);
}

function isTransit(db: DB, accountId: string): boolean {
  return db.prepare('SELECT in_transit FROM financial_accounts WHERE id = ?').pluck().get(accountId) === 1;
}

export function moveMoney(db: DB, input: {
  fromFinancialAccountId: string;
  toFinancialAccountId: string;
  amountPesewas: number;
  /** A MoMo or bank charge, paid from the same place on top of the amount. */
  feePesewas?: number;
  /** Owners may enter a past move; leave out for now. */
  occurredAt?: string;
  reference?: string | null;
  notes?: string | null;
  /** Who is taking the cash to the bank. */
  carriedBy?: string | null;
  /** Owner only: the cash is already in the bank, so nobody needs to confirm it. */
  alreadyInBank?: boolean;
  /** Who approves it, with their PIN. */
  actorWorkerId: string;
  pin: string;
  /** Who is signed in, when a supervisor approves on a cashier's till. */
  signedInWorkerId?: string;
  deviceId: string;
}): { transferId: string; journalEntryId: string; status: MoneyMoveStatus } {
  const fee = input.feePesewas ?? 0;
  if (!Number.isInteger(input.amountPesewas) || input.amountPesewas <= 0) throw new Error('Enter an amount above zero.');
  if (!Number.isInteger(fee) || fee < 0) throw new Error("The charge can't be below zero.");
  const who = approver(db, input.actorWorkerId, input.pin, input.deviceId);
  const from = financialAccount(db, input.fromFinancialAccountId);
  const to = financialAccount(db, input.toFinancialAccountId);
  const locationId = from.locationId;
  if (to.locationId !== locationId) throw new Error('Both places must belong to the same shop.');
  if (from.id === to.id) throw new Error('Choose two different places.');
  if (isTransit(db, from.id) || isTransit(db, to.id)) throw new Error('Confirm the deposit instead.');

  const startedOn = booksStartedOn(db, locationId);
  const now = new Date().toISOString();
  const occurredAt = input.occurredAt ?? now;
  if (Number.isNaN(Date.parse(occurredAt)) || occurredAt > now) throw new Error("The date can't be in the future.");
  if (occurredAt.slice(0, 10) < startedOn) throw new Error("That date is before the shop's books started.");

  const fromShiftId = openShiftOn(db, from, occurredAt);
  if (!who.isOwner) {
    if (!fromShiftId || (to.kind !== 'SAFE' && to.kind !== 'BANK')) {
      throw new Error('A supervisor can move cash from an open till to the safe or the bank. An owner has to do the rest.');
    }
    if (input.occurredAt || input.alreadyInBank || fee > 0) {
      throw new Error('Only an owner can add a charge, a past date or a deposit already made.');
    }
  }

  const leaving = input.amountPesewas + fee;
  const available = fromShiftId ? getCurrentExpectedCash(db, fromShiftId) : financialAccountBalanceAsOf(db, from.id);
  const allowNegative = !fromShiftId
    && db.prepare('SELECT allow_negative FROM financial_accounts WHERE id = ?').pluck().get(from.id) === 1;
  if (leaving > available && !allowNegative) {
    throw new Error(`${from.name} only has ${formatMoneyWithCurrency(Math.max(0, available))}.`);
  }

  const onTheWay = isCash(from.kind) && to.kind === 'BANK' && !input.alreadyInBank;
  const carriedBy = clean(input.carriedBy);
  if (onTheWay && !carriedBy) throw new Error('Say who is taking the cash to the bank.');
  const status: MoneyMoveStatus = onTheWay ? 'ON_THE_WAY' : 'DONE';
  const landing = onTheWay ? transitAccount(db, locationId) : to;
  const transferId = `ft-${uuidv4()}`;
  let journalEntryId = '';
  db.transaction(() => {
    const lines: JournalLineInput[] = [
      { ledgerAccountId: landing.ledgerAccountId, debitPesewas: input.amountPesewas },
      { ledgerAccountId: from.ledgerAccountId, creditPesewas: leaving },
    ];
    if (fee > 0) lines.push({ accountCode: 'EXP_BANK_FEES', debitPesewas: fee });
    journalEntryId = postJournal(db, {
      locationId, businessDate: occurredAt.slice(0, 10), occurredAt,
      sourceType: 'ACCOUNT_TRANSFER', sourceId: transferId, postingType: 'TRANSFER',
      description: `Moved from ${from.name} to ${to.name}${onTheWay ? ' (on the way)' : ''}`,
      actorWorkerId: input.actorWorkerId, deviceId: input.deviceId, lines,
    }).journalEntryId;
    db.prepare(
      `INSERT INTO account_transfers (
         id, location_id, from_financial_account_id, to_financial_account_id,
         amount_pesewas, fee_pesewas, occurred_at, reference, notes, carried_by,
         from_shift_id, to_shift_id, status, journal_entry_id, created_by, updated_by, device_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      transferId, locationId, from.id, to.id, input.amountPesewas, fee, occurredAt,
      clean(input.reference), clean(input.notes), carriedBy,
      fromShiftId, openShiftOn(db, to, occurredAt), status, journalEntryId,
      input.actorWorkerId, input.actorWorkerId, input.deviceId,
    );
    logAudit(db, {
      workerId: input.actorWorkerId, action: 'MONEY_MOVED',
      entityType: 'account_transfers', entityId: transferId,
      afterValue: {
        from: from.name, to: to.name, amountPesewas: input.amountPesewas, feePesewas: fee,
        status, carriedBy, fromShiftId, signedInWorkerId: input.signedInWorkerId ?? input.actorWorkerId,
      },
      deviceId: input.deviceId,
    });
    recordDirectAction(db, {
      kind: 'CASH_MOVED', entityId: transferId, workerId: input.actorWorkerId, locationId,
      summary: `Moved cash from ${from.name} to ${to.name}${onTheWay ? `, taken by ${carriedBy}` : ''}`,
      amountPesewas: input.amountPesewas, reason: clean(input.notes), deviceId: input.deviceId,
    });
  })();
  return { transferId, journalEntryId, status };
}

/** A deposit that was on the way reached the bank, or the cash came back. */
export function settleMoneyOnTheWay(db: DB, input: {
  transferId: string;
  outcome: 'DEPOSITED' | 'RETURNED';
  /** DEPOSITED: what the slip says. Less than was sent needs an owner and a note. */
  arrivedPesewas?: number;
  /** RETURNED: the till or safe it went back to. */
  returnedToFinancialAccountId?: string;
  reference?: string | null;
  notes?: string | null;
  actorWorkerId: string;
  pin: string;
  deviceId: string;
}): { journalEntryId: string; missingPesewas: number } {
  const who = approver(db, input.actorWorkerId, input.pin, input.deviceId);
  const move = db.prepare(
    `SELECT location_id AS locationId, to_financial_account_id AS toId, amount_pesewas AS amount,
            status, created_by AS movedBy
       FROM account_transfers WHERE id = ?`,
  ).get(input.transferId) as
    { locationId: string; toId: string; amount: number; status: MoneyMoveStatus; movedBy: string } | undefined;
  if (!move) throw new Error("That deposit can't be found.");
  if (move.status !== 'ON_THE_WAY') throw new Error('That deposit was already settled.');
  if (!who.isOwner && move.movedBy === input.actorWorkerId) {
    throw new Error('Someone else has to confirm a deposit you approved.');
  }
  const deposited = input.outcome === 'DEPOSITED';
  const arrived = deposited ? input.arrivedPesewas ?? move.amount : 0;
  if (deposited && (!Number.isInteger(arrived) || arrived <= 0 || arrived > move.amount)) {
    throw new Error(`Enter what reached the bank, up to ${formatMoneyWithCurrency(move.amount)}.`);
  }
  const reference = clean(input.reference);
  const notes = clean(input.notes);
  if (deposited && !who.isOwner && !reference) throw new Error('Enter the number on the deposit slip.');
  const missing = deposited ? move.amount - arrived : 0;
  if (missing > 0 && !who.isOwner) throw new Error('Less reached the bank than was sent. An owner has to confirm this one.');
  if (missing > 0 && !notes) throw new Error('Say what happened to the missing money.');

  if (!deposited && !input.returnedToFinancialAccountId) throw new Error('Choose where the cash went back to.');
  const place = financialAccount(db, deposited ? move.toId : input.returnedToFinancialAccountId!);
  if (!deposited) {
    if (!isCash(place.kind) || isTransit(db, place.id) || place.locationId !== move.locationId) {
      throw new Error('Cash goes back to a till or a safe.');
    }
    if (!who.isOwner && place.kind !== 'SAFE') throw new Error('A supervisor returns it to the safe.');
  }

  const now = new Date().toISOString();
  const transit = transitAccount(db, move.locationId);
  let journalEntryId = '';
  db.transaction(() => {
    const lines: JournalLineInput[] = [
      { ledgerAccountId: place.ledgerAccountId, debitPesewas: move.amount - missing },
      { ledgerAccountId: transit.ledgerAccountId, creditPesewas: move.amount },
    ];
    if (missing > 0) lines.push({ accountCode: LEDGER_CODES.CASH_OVER_SHORT, debitPesewas: missing });
    journalEntryId = postJournal(db, {
      locationId: move.locationId, businessDate: now.slice(0, 10), occurredAt: now,
      sourceType: 'ACCOUNT_TRANSFER', sourceId: input.transferId, postingType: 'TRANSFER_SETTLED',
      description: deposited ? `Deposit reached ${place.name}` : `Cash brought back to ${place.name}`,
      actorWorkerId: input.actorWorkerId, deviceId: input.deviceId, lines,
    }).journalEntryId;
    db.prepare(
      `UPDATE account_transfers
          SET status = ?, arrived_pesewas = ?, settled_at = ?, settled_by = ?, settled_reference = ?,
              settled_notes = ?, settled_journal_entry_id = ?, returned_to_financial_account_id = ?,
              returned_shift_id = ?, updated_at = ?, updated_by = ?
        WHERE id = ?`,
    ).run(
      input.outcome, deposited ? arrived : null, now, input.actorWorkerId, reference, notes, journalEntryId,
      deposited ? null : place.id, deposited ? null : openShiftOn(db, place, now),
      now, input.actorWorkerId, input.transferId,
    );
    logAudit(db, {
      workerId: input.actorWorkerId, action: deposited ? 'DEPOSIT_CONFIRMED' : 'DEPOSIT_RETURNED',
      entityType: 'account_transfers', entityId: input.transferId,
      afterValue: { sentPesewas: move.amount, arrivedPesewas: arrived, missingPesewas: missing, place: place.name, reference, notes },
      deviceId: input.deviceId,
    });
    recordDirectAction(db, {
      kind: 'DEPOSIT_SETTLED', entityId: input.transferId, workerId: input.actorWorkerId, locationId: move.locationId,
      summary: deposited ? `Confirmed a deposit into ${place.name}, slip ${reference}` : `Returned cash to ${place.name} instead of the bank`,
      amountPesewas: move.amount, reason: notes, deviceId: input.deviceId,
    });
  })();
  return { journalEntryId, missingPesewas: missing };
}

const MOVE_SQL = `
  SELECT atx.id, f.name AS fromName, t.name AS toName, atx.amount_pesewas AS amountPesewas,
         atx.fee_pesewas AS feePesewas, atx.occurred_at AS occurredAt, atx.carried_by AS carriedBy,
         atx.reference, atx.notes, atx.status, atx.created_by AS movedBy, w.full_name AS movedByName
    FROM account_transfers atx
    JOIN financial_accounts f ON f.id = atx.from_financial_account_id
    JOIN financial_accounts t ON t.id = atx.to_financial_account_id
    JOIN workers w ON w.id = atx.created_by`;

/** Cash taken for the bank that nobody has confirmed yet, oldest first. */
export function listMoneyOnTheWay(db: DB, locationId = DEFAULT_LOCATION_ID): MoneyMoveRow[] {
  return db.prepare(
    `${MOVE_SQL} WHERE atx.location_id = ? AND atx.status = 'ON_THE_WAY' ORDER BY atx.occurred_at, atx.id`,
  ).all(locationId) as MoneyMoveRow[];
}

/** Moves out of one shift's drawer, newest first. */
export function listMovesFromShift(db: DB, shiftId: string): MoneyMoveRow[] {
  return db.prepare(
    `${MOVE_SQL} WHERE atx.from_shift_id = ? ORDER BY atx.occurred_at DESC, atx.id`,
  ).all(shiftId) as MoneyMoveRow[];
}

/**
 * Where this shift's till cash can go, without any balances. `till` is null
 * before the books start: cash then goes out as a plain cash drop.
 */
export function moneyMovePlaces(db: DB, input: { shiftId?: string | null; locationId?: string }): {
  booksStarted: boolean; till: MoneyMovePlace | null; safes: MoneyMovePlace[]; banks: MoneyMovePlace[];
} {
  const locationId = input.locationId ?? DEFAULT_LOCATION_ID;
  const booksStarted = !!db.prepare(
    "SELECT 1 FROM financial_cutovers WHERE location_id = ? AND status = 'ACTIVE'",
  ).get(locationId);
  if (!booksStarted) return { booksStarted, till: null, safes: [], banks: [] };
  const places = db.prepare(
    `SELECT id, name, kind FROM financial_accounts
      WHERE location_id = ? AND active = 1 AND in_transit = 0 ORDER BY name`,
  ).all(locationId) as MoneyMovePlace[];
  const tillId = input.shiftId
    ? db.prepare('SELECT financial_account_id FROM shifts WHERE id = ? AND closed_at IS NULL').pluck().get(input.shiftId)
    : null;
  return {
    booksStarted,
    till: places.find((place) => place.id === tillId) ?? null,
    safes: places.filter((place) => place.kind === 'SAFE'),
    banks: places.filter((place) => place.kind === 'BANK'),
  };
}
