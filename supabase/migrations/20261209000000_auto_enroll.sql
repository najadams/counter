-- Counter central store — automatic sync enrolment.
--
-- Every activated Counter joins sync by itself through the `enroll` Edge
-- Function (supabase/functions/enroll): it proves itself with its vendor-signed
-- activation key, like the online backup, and gets a per-shop token back.
--
--   companies.licensee  the licensee name in the activation key. Installs whose
--                       keys name the same licensee are branches of one company.
--   shops.install_id    <machine code>.<edition>.<device id>: the install that
--                       holds this shop. A shop is never handed to another one.
--
-- Manually provisioned companies and shops (provision_shop) keep working; their
-- licensee and install_id stay null.

alter table companies add column if not exists licensee text;
create unique index if not exists companies_licensee_key on companies (licensee) where licensee is not null;

alter table shops add column if not exists install_id text;
create unique index if not exists shops_install_id_key on shops (install_id) where install_id is not null;
alter table shops add column if not exists enrolled_at timestamptz;
