-- 0059_sales_created_index.sql
-- Recent sales searches every sale in this shop by date, newest first. The
-- existing created_at indexes lead with worker, channel or location, so a
-- plain date range had to scan and sort the whole table.

CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at DESC);
