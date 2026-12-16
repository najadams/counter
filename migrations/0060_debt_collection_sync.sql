-- 0060_debt_collection_sync.sql
-- Debt collection activity flows UP to the central store (CLAUDE.md §10, §21).
--
-- Migration 0040 created customer_debt_followups and customer_payment_promises
-- without sync capture, so HQ never saw who chased whom or what was promised.
-- Both are owned by the one shop that wrote them, so they merge without
-- conflict. Promises are updated in place (OPEN -> KEPT / BROKEN / CANCELLED,
-- by staff or by the system when a payment lands or the date passes), so both
-- tables capture UPDATE as well as INSERT; the central upsert by row id keeps
-- the latest state.

CREATE TRIGGER trg_outbox_customer_debt_followups_ins
AFTER INSERT ON customer_debt_followups
BEGIN
  INSERT INTO sync_outbox (table_name, row_pk, op)
  VALUES ('customer_debt_followups', NEW.id, 'INSERT');
END;

CREATE TRIGGER trg_outbox_customer_debt_followups_upd
AFTER UPDATE ON customer_debt_followups
BEGIN
  INSERT INTO sync_outbox (table_name, row_pk, op)
  VALUES ('customer_debt_followups', NEW.id, 'UPDATE');
END;

CREATE TRIGGER trg_outbox_customer_payment_promises_ins
AFTER INSERT ON customer_payment_promises
BEGIN
  INSERT INTO sync_outbox (table_name, row_pk, op)
  VALUES ('customer_payment_promises', NEW.id, 'INSERT');
END;

CREATE TRIGGER trg_outbox_customer_payment_promises_upd
AFTER UPDATE ON customer_payment_promises
BEGIN
  INSERT INTO sync_outbox (table_name, row_pk, op)
  VALUES ('customer_payment_promises', NEW.id, 'UPDATE');
END;

-- Rows written before this migration never reached the outbox. Queue them once
-- so the central store has the shop's whole collection history, oldest first.
INSERT INTO sync_outbox (table_name, row_pk, op)
SELECT 'customer_debt_followups', id, 'INSERT'
  FROM customer_debt_followups
 ORDER BY created_at, id;

INSERT INTO sync_outbox (table_name, row_pk, op)
SELECT 'customer_payment_promises', id, 'INSERT'
  FROM customer_payment_promises
 ORDER BY created_at, id;
