-- 0061_auto_close_shifts.sql
-- A shift left open can close by itself at the shop's closing time (Settings →
-- Shop → Shifts, off by default). Nobody counted the drawer, so the shift is
-- marked: its counted figure is only a copy of the expected one, and reports
-- must not read the zero difference as "counted and right".

ALTER TABLE shifts ADD COLUMN closed_uncounted INTEGER NOT NULL DEFAULT 0
  CHECK (closed_uncounted IN (0, 1));

-- The owner sees each one on the Staff actions list. SQLite can't widen a
-- CHECK in place, so the table is rebuilt with the new kind; every row, index
-- and trigger is otherwise as in 0058.
CREATE TABLE senior_direct_actions_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('SALE_VOID', 'SALE_EDIT', 'SALE_PRICE', 'STOCK_RECEIPT', 'SHIFT_AUTO_CLOSED')),
  -- As in 0058; for SHIFT_AUTO_CLOSED, shifts.id.
  entity_id TEXT NOT NULL,
  sale_id TEXT REFERENCES sales(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  summary TEXT NOT NULL,
  -- As in 0058; for SHIFT_AUTO_CLOSED, the cash the drawer should hold.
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
