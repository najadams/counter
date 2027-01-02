-- 0062_money_moves.sql
-- Moving money between the till, safe, bank and MoMo (moneyMoves.ts).
--
-- Cash taken to the bank is "on the way" until someone confirms the deposit: it
-- has left the drawer but isn't in the bank yet, so it sits in an account of its
-- own and stays in the shop's total. A move out of (or into) a till with an open
-- shift names that shift, so the cashier's drawer stops expecting the cash.

ALTER TABLE account_transfers ADD COLUMN fee_pesewas INTEGER NOT NULL DEFAULT 0 CHECK (fee_pesewas >= 0);
ALTER TABLE account_transfers ADD COLUMN carried_by TEXT;
-- The open shift whose drawer the cash left, and the one it went into.
ALTER TABLE account_transfers ADD COLUMN from_shift_id TEXT REFERENCES shifts(id);
ALTER TABLE account_transfers ADD COLUMN to_shift_id TEXT REFERENCES shifts(id);
-- DONE: arrived at once. ON_THE_WAY becomes DEPOSITED or RETURNED, once.
ALTER TABLE account_transfers ADD COLUMN status TEXT NOT NULL DEFAULT 'DONE'
  CHECK (status IN ('DONE', 'ON_THE_WAY', 'DEPOSITED', 'RETURNED'));
-- What reached the bank; less than amount_pesewas means cash went missing.
ALTER TABLE account_transfers ADD COLUMN arrived_pesewas INTEGER CHECK (arrived_pesewas >= 0);
ALTER TABLE account_transfers ADD COLUMN settled_at TEXT;
ALTER TABLE account_transfers ADD COLUMN settled_by TEXT REFERENCES workers(id);
ALTER TABLE account_transfers ADD COLUMN settled_reference TEXT;
ALTER TABLE account_transfers ADD COLUMN settled_notes TEXT;
ALTER TABLE account_transfers ADD COLUMN settled_journal_entry_id TEXT REFERENCES journal_entries(id);
-- Where the cash went back to, when the deposit wasn't made.
ALTER TABLE account_transfers ADD COLUMN returned_to_financial_account_id TEXT REFERENCES financial_accounts(id);
ALTER TABLE account_transfers ADD COLUMN returned_shift_id TEXT REFERENCES shifts(id);

CREATE INDEX idx_account_transfers_from_shift ON account_transfers(from_shift_id) WHERE from_shift_id IS NOT NULL;
CREATE INDEX idx_account_transfers_to_shift ON account_transfers(to_shift_id) WHERE to_shift_id IS NOT NULL;
CREATE INDEX idx_account_transfers_returned_shift ON account_transfers(returned_shift_id) WHERE returned_shift_id IS NOT NULL;
CREATE INDEX idx_account_transfers_on_the_way ON account_transfers(location_id, occurred_at) WHERE status = 'ON_THE_WAY';

CREATE TRIGGER trg_account_transfers_settle_once
BEFORE UPDATE ON account_transfers
WHEN OLD.status <> 'ON_THE_WAY'
  OR NEW.id <> OLD.id OR NEW.amount_pesewas <> OLD.amount_pesewas
  OR NEW.fee_pesewas <> OLD.fee_pesewas
  OR NEW.from_financial_account_id <> OLD.from_financial_account_id
  OR NEW.to_financial_account_id <> OLD.to_financial_account_id
  OR NEW.occurred_at <> OLD.occurred_at OR NEW.created_by <> OLD.created_by
  OR NEW.from_shift_id IS NOT OLD.from_shift_id OR NEW.to_shift_id IS NOT OLD.to_shift_id
BEGIN
  SELECT RAISE(ABORT, 'a money move can only be settled once; nothing else on it changes');
END;

CREATE TRIGGER trg_outbox_account_transfers_upd AFTER UPDATE ON account_transfers
BEGIN INSERT INTO sync_outbox (table_name, row_pk, op) VALUES ('account_transfers', NEW.id, 'UPDATE'); END;

-- Nobody counts, renames or pays from this one: it is only cash between two places.
ALTER TABLE financial_accounts ADD COLUMN in_transit INTEGER NOT NULL DEFAULT 0 CHECK (in_transit IN (0, 1));

-- Every shop's migrations create the same two rows, so like the accounts 0047 set
-- up they aren't shop activity and don't go in the sync queue.
DROP TRIGGER trg_outbox_ledger_accounts_ins;
DROP TRIGGER trg_outbox_financial_accounts_ins;

INSERT INTO ledger_accounts (
  id, location_id, code, name, account_class, account_subtype, normal_balance,
  created_by, updated_by, device_id
)
SELECT 'la-' || l.id || '-CASH_ON_THE_WAY', l.id, 'CASH_ON_THE_WAY', 'On the way to the bank',
       'ASSET', 'CASH', 'DEBIT', 'sys-system', 'sys-system', 'migration-0062'
  FROM locations l;

INSERT INTO financial_accounts (
  id, location_id, ledger_account_id, name, kind, in_transit, created_by, updated_by, device_id
)
SELECT 'fa-' || l.id || '-on-the-way', l.id, 'la-' || l.id || '-CASH_ON_THE_WAY',
       'On the way to the bank', 'OTHER_CASH', 1, 'sys-system', 'sys-system', 'migration-0062'
  FROM locations l;

CREATE TRIGGER trg_outbox_ledger_accounts_ins AFTER INSERT ON ledger_accounts
BEGIN INSERT INTO sync_outbox (table_name, row_pk, op) VALUES ('ledger_accounts', NEW.id, 'INSERT'); END;
CREATE TRIGGER trg_outbox_financial_accounts_ins AFTER INSERT ON financial_accounts
BEGIN INSERT INTO sync_outbox (table_name, row_pk, op) VALUES ('financial_accounts', NEW.id, 'INSERT'); END;

-- A supervisor's move and confirmation go on the owner's Staff actions list.
-- SQLite can't widen a CHECK in place, so the table is rebuilt as in 0061.
CREATE TABLE senior_direct_actions_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('SALE_VOID', 'SALE_EDIT', 'SALE_PRICE', 'STOCK_RECEIPT',
                                     'SHIFT_AUTO_CLOSED', 'CASH_MOVED', 'DEPOSIT_SETTLED')),
  -- As in 0061; for CASH_MOVED and DEPOSIT_SETTLED, account_transfers.id.
  entity_id TEXT NOT NULL,
  sale_id TEXT REFERENCES sales(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  summary TEXT NOT NULL,
  amount_pesewas INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  device_id TEXT NOT NULL,
  checked_by TEXT REFERENCES workers(id),
  checked_at TEXT,
  CHECK ((checked_by IS NULL) = (checked_at IS NULL))
);

INSERT INTO senior_direct_actions_new
  (id, kind, entity_id, sale_id, worker_id, location_id, summary, amount_pesewas,
   reason, created_at, device_id, checked_by, checked_at)
SELECT id, kind, entity_id, sale_id, worker_id, location_id, summary, amount_pesewas,
       reason, created_at, device_id, checked_by, checked_at
  FROM senior_direct_actions;

DROP TABLE senior_direct_actions;
ALTER TABLE senior_direct_actions_new RENAME TO senior_direct_actions;

CREATE INDEX idx_senior_direct_actions_unchecked
  ON senior_direct_actions(checked_at, created_at DESC);

CREATE TRIGGER trg_senior_direct_actions_immutable
BEFORE UPDATE ON senior_direct_actions
WHEN OLD.checked_at IS NOT NULL
  OR NEW.id <> OLD.id OR NEW.kind <> OLD.kind OR NEW.entity_id <> OLD.entity_id
  OR NEW.worker_id <> OLD.worker_id OR NEW.summary <> OLD.summary
  OR NEW.amount_pesewas <> OLD.amount_pesewas OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a direct action is immutable once checked; only the check can be set');
END;

CREATE TRIGGER trg_senior_direct_actions_no_delete
BEFORE DELETE ON senior_direct_actions
BEGIN
  SELECT RAISE(ABORT, 'direct actions cannot be deleted');
END;

-- Cash an owner paid out of, or put into, a till while its shift was open: a
-- supplier, a cost, a bill, equipment, a loan, their own money (tillCash.ts).
-- Negative left the drawer. It only ties a payment recorded elsewhere to the
-- drawer, so it isn't synced: the payment itself is.
CREATE TABLE till_cash_entries (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  amount_pesewas INTEGER NOT NULL CHECK (amount_pesewas <> 0),
  source_type TEXT NOT NULL CHECK (source_type IN (
    'SUPPLIER_PAYMENT', 'BUSINESS_EXPENSE', 'OBLIGATION_PAYMENT', 'FIXED_ASSET',
    'ASSET_DISPOSAL', 'LOAN_RECEIPT', 'OWNER_CONTRIBUTION')),
  source_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT NOT NULL REFERENCES workers(id),
  device_id TEXT NOT NULL,
  UNIQUE (source_type, source_id)
);
CREATE INDEX idx_till_cash_entries_shift ON till_cash_entries(shift_id);

CREATE TRIGGER trg_till_cash_entries_immutable BEFORE UPDATE ON till_cash_entries
BEGIN SELECT RAISE(ABORT, 'till cash entries cannot be changed'); END;
CREATE TRIGGER trg_till_cash_entries_no_delete BEFORE DELETE ON till_cash_entries
BEGIN SELECT RAISE(ABORT, 'till cash entries cannot be deleted'); END;
