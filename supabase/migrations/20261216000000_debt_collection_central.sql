-- Debt collection activity from every shop (local migration 0060).
--
-- Shops push customer_debt_followups and customer_payment_promises through
-- ingest like every other up-flow table: one row per (company, shop, table,
-- row id) in shop_events, upserted, so a promise's later UPDATE (OPEN -> KEPT /
-- BROKEN / CANCELLED) overwrites its earlier state. ingest needs no change; it
-- takes any table the shop's outbox sends and stamps company_id server-side.
--
-- These are typed, tenant-keyed projections for HQ reporting, the same shape
-- as sales_central. shop_events keeps RLS on with no policies; the views are
-- security_invoker, so they add no client access and are read only by
-- service-role functions.

create or replace view customer_debt_followups_central with (security_invoker = on) as
select
  company_id,
  shop_id,
  row_id as followup_id,
  data->>'customer_id' as customer_id,
  data->>'sale_id' as sale_id,
  data->>'contact_method' as contact_method,
  data->>'outcome' as outcome,
  data->>'notes' as notes,
  data->>'next_follow_up_at' as next_follow_up_at,
  data->>'created_at' as created_at,
  data->>'created_by' as created_by,
  data->>'device_id' as device_id,
  ingested_at
from shop_events
where table_name = 'customer_debt_followups';

create or replace view customer_payment_promises_central with (security_invoker = on) as
select
  company_id,
  shop_id,
  row_id as promise_id,
  data->>'customer_id' as customer_id,
  data->>'sale_id' as sale_id,
  (data->>'promised_amount_pesewas')::bigint as promised_amount_pesewas,
  data->>'promise_due_date' as promise_due_date,
  data->>'status' as status,
  data->>'notes' as notes,
  data->>'fulfilled_payment_id' as fulfilled_payment_id,
  data->>'created_at' as created_at,
  data->>'created_by' as created_by,
  data->>'updated_at' as updated_at,
  data->>'updated_by' as updated_by,
  data->>'device_id' as device_id,
  ingested_at
from shop_events
where table_name = 'customer_payment_promises';
