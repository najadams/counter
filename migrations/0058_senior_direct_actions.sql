-- 0058_senior_direct_actions.sql
-- Owners and supervisors void a sale, edit a sale, change a line's price and
-- receive stock directly, without a second person approving it first. An owner's own action needs no
-- one else's eyes. A supervisor's is listed here until an owner or founder
-- marks it checked: the approval comes after the fact instead of before.
--
-- The void and stock receipt themselves are still recorded as their usual
-- requests (approved in the same step) and audited; this table is only the
-- owner's to-check list. Rows are never deleted; the check can be set once.

CREATE TABLE senior_direct_actions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('SALE_VOID', 'SALE_EDIT', 'SALE_PRICE', 'STOCK_RECEIPT')),
  -- sale_void_requests.id, the edited (new) sales.id, the sale rung at a set
  -- price, or stock_receipt_requests.id
  entity_id TEXT NOT NULL,
  -- The sale voided or edited (the original), for sale actions.
  sale_id TEXT REFERENCES sales(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  summary TEXT NOT NULL,
  -- Money the action moved: the sale voided, the change in an edited sale's
  -- total (signed), the difference set prices made against the catalog
  -- (signed), or a delivery's payable.
  amount_pesewas INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  device_id TEXT NOT NULL,
  checked_by TEXT REFERENCES workers(id),
  checked_at TEXT,
  CHECK ((checked_by IS NULL) = (checked_at IS NULL))
);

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
