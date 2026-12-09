// Automatic sync sign-up. Every activated Counter joins the central store by
// itself: it proves itself with its activation key (as the online backup does)
// and the `enroll` function (supabase/functions/enroll) hands back a shop id,
// role and token, which go into device_config exactly as Settings -> Sync would
// write them. Installs licensed to the same business land in one company.
//
// It runs when the till has no working login for the current central store:
// never set up, still on the old project, or set up before automatic sign-up
// existed. A shop set up by hand on some other central store is left alone.
// A failure (offline, refused) is quiet and tried again within the hour.
//
// COUNTER_SYNC_AUTO=0 turns it off for an install. Dev runs don't enroll
// unless COUNTER_SYNC_AUTO=1.

import type { Database as DB } from 'better-sqlite3';
import { CENTRAL_HOST, OLD_CENTRAL_HOST, readSyncConfigView, writeSyncConfig, type SyncConfig } from './config.js';

export const CENTRAL_URL = `https://${CENTRAL_HOST}/functions/v1/`;
const ENROLLED_KEY = 'sync_enrolled_at';
const RETRY_EVERY_MS = 60 * 60 * 1000;

export interface EnrollConfig {
  db: DB;
  deviceId: string;
  edition: 'STANDARD' | 'VAT' | 'FRIENDLY' | 'COUNTERS';
  enabled: boolean;
  /** Override for tests: where the functions live. */
  centralUrl?: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export type EnrollResult =
  | { enrolled: true; config: SyncConfig }
  | { enrolled: false; reason: 'disabled' | 'not-activated' | 'not-needed' }
  | { enrolled: false; reason: 'failed'; error: string };

function configValue(db: DB, key: string): string | undefined {
  return (db.prepare('SELECT value FROM device_config WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function hostOf(url: string): string | null {
  try { return new URL(url).host.toLowerCase(); } catch { return null; }
}

/** Whether this till should sign itself up now. */
export function needsEnrolment(db: DB, centralUrl = CENTRAL_URL): boolean {
  const view = readSyncConfigView(db);
  if (!view.centralUrl || !view.hasToken) return true;
  const host = hostOf(view.centralUrl);
  if (host === OLD_CENTRAL_HOST) return true;
  // On the current store but with a login from before automatic sign-up
  // (v0.4.12 moved the address and kept a token the new store never issued).
  return host === hostOf(centralUrl) && !configValue(db, ENROLLED_KEY);
}

/** Sign up once. Never throws. */
export async function enrollOnce(cfg: EnrollConfig): Promise<EnrollResult> {
  if (!cfg.enabled) return { enrolled: false, reason: 'disabled' };
  const centralUrl = cfg.centralUrl ?? CENTRAL_URL;
  if (!needsEnrolment(cfg.db, centralUrl)) return { enrolled: false, reason: 'not-needed' };
  const activationKey = configValue(cfg.db, 'activation_key');
  if (!activationKey) return { enrolled: false, reason: 'not-activated' };

  const before = readSyncConfigView(cfg.db);
  try {
    const res = await (cfg.fetchImpl ?? fetch)(new URL('enroll', centralUrl).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activationKey, deviceId: cfg.deviceId, edition: cfg.edition,
        shopIdHint: before.shopId ?? undefined, roleHint: before.centralUrl ? before.role : undefined,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    let body: Record<string, unknown> = {};
    try { body = await res.json() as Record<string, unknown>; } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`sync sign-up refused: ${typeof body['error'] === 'string' ? body['error'] : `HTTP ${res.status}`}`);
    const { shopId, role, token } = body;
    if (typeof shopId !== 'string' || typeof token !== 'string' || (role !== 'HQ' && role !== 'SHOP')) {
      throw new Error('sync sign-up: unexpected reply');
    }
    cfg.db.transaction(() => {
      writeSyncConfig(cfg.db, { shopId, centralUrl, token, role });
      cfg.db.prepare(
        `INSERT INTO device_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(ENROLLED_KEY, new Date().toISOString());
    })();
    return { enrolled: true, config: { shopId, centralUrl, token, role } };
  } catch (err) {
    return { enrolled: false, reason: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}

/** Try now and then hourly until signed up; `onEnrolled` starts the workers.
 *  Returns a stop function. */
export function startEnrolment(cfg: EnrollConfig, onEnrolled: (config: SyncConfig) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const attempt = async () => {
    const r = await enrollOnce(cfg);
    if (stopped) return;
    if (r.enrolled) {
      cfg.log?.(`[sync] signed up as ${r.config.role} ${r.config.shopId}`);
      onEnrolled(r.config);
      return;
    }
    if (r.reason === 'failed') {
      cfg.log?.(`[sync] sign-up failed (will retry): ${r.error}`);
    }
    if (r.reason === 'failed' || r.reason === 'not-activated') {
      timer = setTimeout(() => void attempt(), RETRY_EVERY_MS);
      timer.unref?.();
    }
  };
  void attempt();
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
