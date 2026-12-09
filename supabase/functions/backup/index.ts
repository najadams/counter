// POST /functions/v1/backup — automatic online backup of a Counter install.
//
// Every activated Counter calls this by itself (src/main/services/cloudBackup.ts);
// the address is baked into the app, so there is nothing to provision. Auth is
// the install's own activation key: an Ed25519 signature by the vendor that
// only a licensed install holds. Someone with just a copy of the app can store
// nothing here. The key also names the PC (its machine code), so an install can
// only ever write under its own folder.
//
// Two steps, because a database is too big to pass through a function:
//   { action: "begin",  ... }  -> { path, uploadUrl }   a one-off upload address
//   (the till PUTs the gzipped snapshot straight to Storage)
//   { action: "commit", path, sha256, takenAt, ... } -> { ok, kept }
// Commit records the snapshot and removes everything but the newest KEEP for
// that install, including uploads that were begun and never committed.
//
// Deploy with verify_jwt=false (auth is the activation key, checked here).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/auth.ts";
import { verifyActivationKey } from "../_shared/activation.ts";

const BUCKET = "install-backups";
const KEEP = 7;
/** An install can't start uploads more often than this. */
const MIN_GAP_MS = 20 * 60 * 1000;
const EDITIONS = new Set(["STANDARD", "VAT", "FRIENDLY", "COUNTERS"]);

interface Body {
  action?: string;
  activationKey?: string;
  deviceId?: string;
  edition?: string;
  appVersion?: string;
  path?: string;
  sha256?: string;
  takenAt?: string;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "malformed json" }, 400);
  }

  const install = await verifyActivationKey(body.activationKey);
  if (!install) return jsonResponse({ error: "unauthorized" }, 401);

  const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
  const edition = typeof body.edition === "string" ? body.edition : "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId) || !EDITIONS.has(edition)) {
    return jsonResponse({ error: "deviceId or edition missing or malformed" }, 400);
  }
  const appVersion = typeof body.appVersion === "string" ? body.appVersion.slice(0, 32) : null;
  const installId = `${install.machineCode}.${edition}.${deviceId}`;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  if (body.action === "begin") return begin(supabase, installId, install, { deviceId, edition, appVersion });
  if (body.action === "commit") return commit(supabase, installId, body, appVersion);
  return jsonResponse({ error: "unknown action" }, 400);
});

async function begin(
  supabase: SupabaseClient,
  installId: string,
  install: { machineCode: string; licensee: string },
  meta: { deviceId: string; edition: string; appVersion: string | null },
): Promise<Response> {
  const now = new Date();
  const { data: existing, error: readErr } = await supabase
    .from("backup_installs").select("last_seen_at").eq("install_id", installId).maybeSingle();
  if (readErr) return jsonResponse({ error: readErr.message }, 500);
  if (existing && now.getTime() - new Date(existing.last_seen_at).getTime() < MIN_GAP_MS) {
    return jsonResponse({ error: "too soon after the last backup; try again later" }, 429);
  }

  const { error: upsertErr } = await supabase.from("backup_installs").upsert({
    install_id: installId,
    machine_code: install.machineCode,
    edition: meta.edition,
    device_id: meta.deviceId,
    licensee: install.licensee,
    app_version: meta.appVersion,
    last_seen_at: now.toISOString(),
  }, { onConflict: "install_id" });
  if (upsertErr) return jsonResponse({ error: upsertErr.message }, 500);

  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const path = `${installId}/counter-${stamp}.db.gz`;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return jsonResponse({ error: error?.message ?? "could not start the upload" }, 500);
  return jsonResponse({ path, uploadUrl: data.signedUrl });
}

async function commit(
  supabase: SupabaseClient, installId: string, body: Body, appVersion: string | null,
): Promise<Response> {
  const path = typeof body.path === "string" ? body.path : "";
  const name = path.slice(installId.length + 1);
  if (!path.startsWith(`${installId}/`) || !/^counter-[0-9TZ-]+\.db\.gz$/.test(name)) {
    return jsonResponse({ error: "that path is not this install's" }, 403);
  }
  if (typeof body.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.sha256)) {
    return jsonResponse({ error: "sha256 missing or malformed" }, 400);
  }
  const takenAt = new Date(body.takenAt ?? "");
  if (Number.isNaN(takenAt.getTime())) return jsonResponse({ error: "takenAt missing or malformed" }, 400);

  // Only record what is really in the bucket, at the size Storage holds.
  const { data: objects, error: listErr } = await supabase.storage.from(BUCKET)
    .list(installId, { limit: 1000 });
  if (listErr) return jsonResponse({ error: listErr.message }, 500);
  const stored = (objects ?? []).find((o) => o.name === name);
  const sizeBytes = Number(stored?.metadata?.size ?? 0);
  if (!stored || sizeBytes <= 0) return jsonResponse({ error: "the upload did not arrive" }, 409);

  const { error: insertErr } = await supabase.from("install_backups").upsert({
    install_id: installId,
    object_path: path,
    size_bytes: sizeBytes,
    sha256: body.sha256,
    app_version: appVersion,
    taken_at: takenAt.toISOString(),
  }, { onConflict: "object_path" });
  if (insertErr) return jsonResponse({ error: insertErr.message }, 500);

  await supabase.from("backup_installs")
    .update({ last_backup_at: new Date().toISOString(), app_version: appVersion })
    .eq("install_id", installId);

  // Keep the newest KEEP recorded snapshots; drop the rest, and any object in
  // the folder that was never recorded.
  const { data: rows } = await supabase.from("install_backups")
    .select("id, object_path").eq("install_id", installId)
    .order("taken_at", { ascending: false }).order("id", { ascending: false });
  const keep = new Set((rows ?? []).slice(0, KEEP).map((r) => r.object_path));
  const oldRows = (rows ?? []).slice(KEEP);
  const doomed = (objects ?? [])
    .map((o) => `${installId}/${o.name}`)
    .filter((p) => !keep.has(p));
  if (doomed.length > 0) await supabase.storage.from(BUCKET).remove(doomed);
  if (oldRows.length > 0) {
    await supabase.from("install_backups").delete().in("id", oldRows.map((r) => r.id));
  }

  return jsonResponse({ ok: true, sizeBytes, kept: keep.size });
}
