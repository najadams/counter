-- Counter central store — automatic online backup of every install.
--
-- Every activated Counter uploads a gzipped snapshot of its whole SQLite
-- database to the private `install-backups` bucket through the `backup` Edge
-- Function (supabase/functions/backup). Unlike sync (shops/shop_events), this
-- needs no provisioning: the install proves itself with its vendor-signed
-- activation key, so the address can be baked into the app.
--
--   backup_installs   one row per install (PC + edition + database)
--   install_backups   one row per stored snapshot; the newest few are kept
--
-- RLS is on with no policies: only the service-role Edge Function reads or
-- writes these, and the bucket is private.

create table if not exists backup_installs (
  install_id     text primary key,          -- <machine code>.<edition>.<device id>
  machine_code   text not null,             -- from the signed activation key
  edition        text not null,             -- STANDARD | VAT | FRIENDLY | COUNTERS
  device_id      text not null,             -- the database's own id
  licensee       text not null,             -- business the key was issued to
  app_version    text,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  last_backup_at timestamptz
);
alter table backup_installs enable row level security;

create table if not exists install_backups (
  id          bigint generated always as identity primary key,
  install_id  text not null references backup_installs (install_id) on delete cascade,
  object_path text not null unique,         -- path inside the install-backups bucket
  size_bytes  bigint not null,
  sha256      text not null,                -- of the gzipped file, as the till computed it
  app_version text,
  taken_at    timestamptz not null,
  created_at  timestamptz not null default now()
);
alter table install_backups enable row level security;
create index if not exists idx_install_backups_install on install_backups (install_id, taken_at desc);

insert into storage.buckets (id, name, public, file_size_limit)
values ('install-backups', 'install-backups', false, 52428800)
on conflict (id) do nothing;
