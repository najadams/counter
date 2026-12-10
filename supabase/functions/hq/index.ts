// /functions/v1/hq — which shop is this company's HQ, and making this shop HQ.
//
//   GET  -> { role, hqShopId }      the caller's role as the central store has it
//   POST -> { role: "HQ", hqShopId } the caller becomes its company's HQ
//
// The caller authenticates with its own shop token (_shared/auth.ts), so it can
// only ever change its own company, and only make ITSELF HQ. The company's
// previous HQ becomes an ordinary SHOP: one HQ per company, since /catalog
// serves the catalog of exactly one. The till asks for this from Settings ->
// Sync -> "Make this branch HQ" (OWNER/FOUNDER only); every till checks its role
// here at start-up, so a till that lost HQ goes back to pulling the catalog.
//
// Deploy with verify_jwt=false (auth is the per-shop token, checked in-body).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { authenticate, jsonResponse } from "../_shared/auth.ts";

Deno.serve(async (req: Request) => {
  if (req.method !== "GET" && req.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const shop = await authenticate(req, supabase);
  if (!shop) return jsonResponse({ error: "unauthorized" }, 401);

  if (req.method === "POST") {
    const demote = await supabase.from("shops").update({ role: "SHOP" })
      .eq("company_id", shop.company_id).eq("role", "HQ").neq("shop_id", shop.shop_id);
    if (demote.error) return jsonResponse({ error: demote.error.message }, 500);
    const promote = await supabase.from("shops").update({ role: "HQ" })
      .eq("company_id", shop.company_id).eq("shop_id", shop.shop_id);
    if (promote.error) return jsonResponse({ error: promote.error.message }, 500);
    return jsonResponse({ role: "HQ", hqShopId: shop.shop_id });
  }

  const { data: hq, error } = await supabase.from("shops").select("shop_id")
    .eq("company_id", shop.company_id).eq("role", "HQ").limit(1).maybeSingle();
  if (error) return jsonResponse({ error: error.message }, 500);
  return jsonResponse({ role: shop.role === "HQ" ? "HQ" : "SHOP", hqShopId: hq?.shop_id ?? null });
});
