// POST /functions/v1/enroll — automatic sync sign-up for a Counter install.
//
// Every activated Counter calls this by itself (src/main/sync/enroll.ts) when it
// has no working sync login. Auth is the install's activation key, verified
// against the vendor public key, as in the `backup` function. The key's licensee
// names the company: installs licensed to the same business are its branches.
//
//   { activationKey, deviceId, edition, shopIdHint?, roleHint? }
//     -> { shopId, role, token }
//
// The install gets the shop it already holds (a fresh token each call), or a new
// one. shopIdHint keeps the id a branch used before; it is honoured only if no
// other install holds that id in the company. roleHint 'HQ' is honoured only
// while the company has no HQ. Only sha256(token) is stored.
//
// Deploy with verify_jwt=false (auth is the activation key, checked here).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/auth.ts";
import { verifyActivationKey } from "../_shared/activation.ts";

const EDITIONS = new Set(["STANDARD", "VAT", "FRIENDLY", "COUNTERS"]);
const SHOP_ID = /^[A-Za-z0-9_-]{1,40}$/;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return "cnt_" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "Osu Drinks Ltd" -> "OSU-DRINKS-LTD-3f9a1c" (the hash keeps codes unique). */
async function companyCode(licensee: string): Promise<string> {
  const slug = licensee.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "SHOP";
  return `${slug}-${(await sha256Hex(licensee)).slice(0, 6)}`;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);
  let body: Record<string, unknown>;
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
  const installId = `${install.machineCode}.${edition}.${deviceId}`;
  const licensee = install.licensee.trim() || install.machineCode;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const fail = (e: { message: string }) => jsonResponse({ error: e.message }, 500);

  // The company: one per licensee.
  let { data: company, error } = await supabase.from("companies").select("id").eq("licensee", licensee).maybeSingle();
  if (error) return fail(error);
  if (!company) {
    const ins = await supabase.from("companies")
      .upsert({ code: await companyCode(licensee), name: licensee, licensee }, { onConflict: "code" })
      .select("id").single();
    if (ins.error) return fail(ins.error);
    company = ins.data;
  }
  const companyId = company!.id as string;

  const token = newToken();
  const tokenHash = await sha256Hex(token);
  const now = new Date().toISOString();

  // Already enrolled: same shop, new token.
  const held = await supabase.from("shops").select("company_id, shop_id, role").eq("install_id", installId).maybeSingle();
  if (held.error) return fail(held.error);
  if (held.data) {
    const up = await supabase.from("shops").update({ token_hash: tokenHash, enrolled_at: now })
      .eq("install_id", installId);
    if (up.error) return fail(up.error);
    return jsonResponse({ shopId: held.data.shop_id, role: held.data.role, token });
  }

  // New: the id it used before if free, else one from its machine code.
  // An id is free when no shop has it, or only one set up by hand (no install).
  const free = async (id: string): Promise<boolean | { message: string }> => {
    const taken = await supabase.from("shops").select("install_id")
      .eq("company_id", companyId).eq("shop_id", id).maybeSingle();
    if (taken.error) return taken.error;
    return !taken.data || taken.data.install_id === null;
  };
  const hint = typeof body.shopIdHint === "string" && SHOP_ID.test(body.shopIdHint) ? body.shopIdHint : null;
  const base = `${install.machineCode.slice(0, 8)}-${edition[0]}${deviceId.replace(/-/g, "").slice(0, 6)}`.toUpperCase();
  const candidates = [
    ...(hint ? [hint] : []),
    base,
    ...Array.from({ length: 5 }, () => `${base}-${newToken().slice(4, 8).toUpperCase()}`),
  ];
  let shopId: string | null = null;
  for (const id of candidates) {
    const ok = await free(id);
    if (typeof ok === "object") return fail(ok);
    if (ok) { shopId = id; break; }
  }
  if (!shopId) return jsonResponse({ error: "no free shop id; try again" }, 503);

  let role = "SHOP";
  if (body.roleHint === "HQ") {
    const hq = await supabase.from("shops").select("shop_id").eq("company_id", companyId).eq("role", "HQ").limit(1);
    if (hq.error) return fail(hq.error);
    if ((hq.data ?? []).length === 0) role = "HQ";
  }

  const put = await supabase.from("shops").upsert({
    company_id: companyId, shop_id: shopId, name: `${licensee} (${shopId})`, token_hash: tokenHash,
    role, install_id: installId, enrolled_at: now,
  }, { onConflict: "company_id,shop_id" });
  if (put.error) return fail(put.error);
  return jsonResponse({ shopId, role, token });
});
