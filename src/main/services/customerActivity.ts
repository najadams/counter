// Customer activity and buying patterns, for the Customers page (Activity
// view) and a customer's own page (What they buy). Read-only.
//
// Everything is net of customer returns (dated the day of the return, as the
// reports do) and leaves voided sales out, so a corrected sale counts once.
// The intelligence "customer winback" item judges inactivity with the same
// classifyActivity() so the two never disagree.
//
// A "visit" is a calendar day with at least one sale: two receipts on one
// trip don't make the customer look twice as regular.

import type { Database as DB } from 'better-sqlite3';
import { formatStockInMixedUnits } from '../../shared/lib/units.js';

import type {
  ActivityStatus, CustomerActivityList, CustomerActivityRow, CustomerClass,
  CustomerProductInsights, CustomerProductRow, StoppedProductRow,
} from '../../shared/types/ipc.js';

export type { ActivityStatus, CustomerClass };

const DAY_MS = 86_400_000;
/** Below this many visits there's no usual gap to judge by. */
export const MIN_VISITS_FOR_GAP = 3;

export interface ActivityInput {
  visits: number;
  firstPurchase: string | null;
  lastPurchase: string | null;
  spend30: number;
  spendPrev30: number;
}

export interface ActivityVerdict {
  status: ActivityStatus;
  daysSinceLast: number | null;
  usualGapDays: number | null;
  /** Days without a visit after which the customer counts as gone quiet. */
  quietAfterDays: number;
}

function wholeDaysBetween(fromIso: string, to: Date): number {
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00.000Z`);
  const today = Date.parse(`${to.toISOString().slice(0, 10)}T00:00:00.000Z`);
  return Math.max(0, Math.floor((today - from) / DAY_MS));
}

export function usualGapDays(visits: number, firstPurchase: string | null, lastPurchase: string | null): number | null {
  if (visits < MIN_VISITS_FOR_GAP || !firstPurchase || !lastPurchase) return null;
  const span = wholeDaysBetween(firstPurchase, new Date(`${lastPurchase.slice(0, 10)}T00:00:00.000Z`));
  return Math.max(1, Math.round(span / (visits - 1)));
}

/**
 * New: under 3 visits, first within 30 days. Gone quiet: no visit for
 * max(14, 1.5 × usual gap) days (30 without a gap). Lost: max(90, 4 × gap)
 * (90 without). Slowing: still visiting, but the last 30 days' spend is under
 * half the 30 before.
 */
export function classifyActivity(input: ActivityInput, now = new Date()): ActivityVerdict {
  const gap = usualGapDays(input.visits, input.firstPurchase, input.lastPurchase);
  const quietAfterDays = gap == null ? 30 : Math.max(14, Math.ceil(gap * 1.5));
  const lostAfterDays = gap == null ? 90 : Math.max(90, gap * 4);
  if (input.visits === 0 || !input.lastPurchase || !input.firstPurchase) {
    return { status: 'NEVER', daysSinceLast: null, usualGapDays: null, quietAfterDays };
  }
  const daysSinceLast = wholeDaysBetween(input.lastPurchase, now);
  const daysSinceFirst = wholeDaysBetween(input.firstPurchase, now);
  let status: ActivityStatus;
  if (input.visits < MIN_VISITS_FOR_GAP && daysSinceFirst <= 30) status = 'NEW';
  else if (daysSinceLast > lostAfterDays) status = 'LOST';
  else if (daysSinceLast > quietAfterDays) status = 'GONE_QUIET';
  else if (input.spendPrev30 > 0 && input.spend30 * 2 < input.spendPrev30) status = 'SLOWING';
  else status = 'ACTIVE';
  return { status, daysSinceLast, usualGapDays: gap, quietAfterDays };
}

/** A: the customers making up the first 80% of lifetime spend; B: to 95%; C: the rest. */
export function classifyByValue<T extends { id: string; lifetimeSpendPesewas: number }>(rows: readonly T[]): Map<string, CustomerClass> {
  const total = rows.reduce((sum, r) => sum + Math.max(0, r.lifetimeSpendPesewas), 0);
  const out = new Map<string, CustomerClass>();
  let cumulative = 0;
  for (const r of [...rows].sort((a, b) => b.lifetimeSpendPesewas - a.lifetimeSpendPesewas)) {
    const prior = cumulative;
    cumulative += Math.max(0, r.lifetimeSpendPesewas);
    out.set(r.id, total <= 0 || r.lifetimeSpendPesewas <= 0 ? 'C'
      : prior < total * 0.8 ? 'A' : prior < total * 0.95 ? 'B' : 'C');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Customers page: everyone's activity.

interface SpendRow { customerId: string; lifetime: number; spend30: number; spendPrev30: number }

function returnsByCustomer(db: DB, since30: string, since60: string, customerId?: string): Map<string, SpendRow> {
  const rows = db.prepare(
    `SELECT customer_id AS customerId,
            COALESCE(SUM(total_refund_pesewas), 0) AS lifetime,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN total_refund_pesewas ELSE 0 END), 0) AS spend30,
            COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN total_refund_pesewas ELSE 0 END), 0) AS spendPrev30
       FROM customer_returns
      ${customerId ? 'WHERE customer_id = ?' : ''}
      GROUP BY customer_id`,
  ).all(since30, since60, since30, ...(customerId ? [customerId] : [])) as SpendRow[];
  return new Map(rows.map((r) => [r.customerId, r]));
}

export function listCustomerActivity(db: DB, now = new Date()): CustomerActivityList {
  const since30 = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const since60 = new Date(now.getTime() - 60 * DAY_MS).toISOString();
  const rows = db.prepare(
    `SELECT c.id, c.display_name AS displayName, c.business_name AS businessName,
            c.phone, c.customer_type AS customerType,
            COUNT(DISTINCT substr(s.created_at, 1, 10)) AS visits,
            MIN(s.created_at) AS firstPurchaseAt,
            MAX(s.created_at) AS lastPurchaseAt,
            COALESCE(SUM(s.total_pesewas), 0) AS lifetime,
            COALESCE(SUM(CASE WHEN s.created_at >= ? THEN s.total_pesewas ELSE 0 END), 0) AS spend30,
            COALESCE(SUM(CASE WHEN s.created_at >= ? AND s.created_at < ? THEN s.total_pesewas ELSE 0 END), 0) AS spendPrev30
       FROM customers c
       LEFT JOIN sales s ON s.customer_id = c.id AND s.voided = 0
      WHERE c.deleted_at IS NULL
      GROUP BY c.id`,
  ).all(since30, since60, since30) as Array<{
    id: string; displayName: string; businessName: string | null; phone: string; customerType: string;
    visits: number; firstPurchaseAt: string | null; lastPurchaseAt: string | null;
    lifetime: number; spend30: number; spendPrev30: number;
  }>;
  const returns = returnsByCustomer(db, since30, since60);

  const withSpend = rows.map((r) => {
    const ret = returns.get(r.id);
    return {
      ...r,
      lifetimeSpendPesewas: r.lifetime - (ret?.lifetime ?? 0),
      spend30Pesewas: r.spend30 - (ret?.spend30 ?? 0),
      spendPrev30Pesewas: r.spendPrev30 - (ret?.spendPrev30 ?? 0),
    };
  });
  const classes = classifyByValue(withSpend);
  const counts: Record<ActivityStatus, number> = { NEW: 0, ACTIVE: 0, SLOWING: 0, GONE_QUIET: 0, LOST: 0, NEVER: 0 };

  const out = withSpend.map((r): CustomerActivityRow => {
    const v = classifyActivity({
      visits: r.visits, firstPurchase: r.firstPurchaseAt, lastPurchase: r.lastPurchaseAt,
      spend30: r.spend30Pesewas, spendPrev30: r.spendPrev30Pesewas,
    }, now);
    counts[v.status]++;
    return {
      id: r.id, displayName: r.displayName, businessName: r.businessName, phone: r.phone,
      customerType: r.customerType, visits: r.visits,
      firstPurchaseAt: r.firstPurchaseAt, lastPurchaseAt: r.lastPurchaseAt,
      daysSinceLast: v.daysSinceLast, usualGapDays: v.usualGapDays,
      spend30Pesewas: r.spend30Pesewas, spendPrev30Pesewas: r.spendPrev30Pesewas,
      lifetimeSpendPesewas: r.lifetimeSpendPesewas,
      customerClass: classes.get(r.id) ?? 'C', status: v.status,
    };
  });
  out.sort((a, b) => b.lifetimeSpendPesewas - a.lifetimeSpendPesewas || a.displayName.localeCompare(b.displayName));
  return { rows: out, counts };
}

// ---------------------------------------------------------------------------
// A customer's own page: what they buy.

interface LineAgg {
  productId: string; name: string; sku: string;
  canonical: number; spend: number; timesBought: number; lastAt: string;
}

function productLines(db: DB, customerId: string, fromIso: string | null, toIso: string | null): Map<string, LineAgg> {
  const where = ['s.customer_id = ?', 's.voided = 0'];
  const params: unknown[] = [customerId];
  if (fromIso) { where.push('s.created_at >= ?'); params.push(fromIso); }
  if (toIso) { where.push('s.created_at < ?'); params.push(toIso); }
  const rows = db.prepare(
    `SELECT sl.product_id AS productId, p.name, p.sku,
            SUM(sl.quantity * COALESCE(pu.conversion_factor, 1)) AS canonical,
            SUM(sl.line_total_pesewas) AS spend,
            COUNT(DISTINCT substr(s.created_at, 1, 10)) AS timesBought,
            MAX(s.created_at) AS lastAt
       FROM sale_lines sl
       JOIN sales s ON s.id = sl.sale_id
       JOIN products p ON p.id = sl.product_id
       LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
      WHERE ${where.join(' AND ')}
      GROUP BY sl.product_id`,
  ).all(...params) as LineAgg[];
  const out = new Map(rows.map((r) => [r.productId, r]));

  const rWhere = ['r.customer_id = ?'];
  const rParams: unknown[] = [customerId];
  if (fromIso) { rWhere.push('r.created_at >= ?'); rParams.push(fromIso); }
  if (toIso) { rWhere.push('r.created_at < ?'); rParams.push(toIso); }
  const returned = db.prepare(
    `SELECT rl.product_id AS productId,
            SUM(rl.quantity * COALESCE(pu.conversion_factor, 1)) AS canonical,
            SUM(rl.line_total_pesewas) AS spend
       FROM customer_return_lines rl
       JOIN customer_returns r ON r.id = rl.return_id
       LEFT JOIN product_units pu ON pu.id = rl.applies_to_unit_id
      WHERE ${rWhere.join(' AND ')}
      GROUP BY rl.product_id`,
  ).all(...rParams) as Array<{ productId: string; canonical: number; spend: number }>;
  for (const r of returned) {
    const line = out.get(r.productId);
    if (!line) continue; // returned in this period, bought before it
    line.canonical -= r.canonical;
    line.spend -= r.spend;
  }
  return out;
}

function unitsFor(db: DB, productId: string): Array<{ unitName: string; conversionFactor: number }> {
  return db.prepare(
    `SELECT unit_name AS unitName, conversion_factor AS conversionFactor
       FROM product_units WHERE product_id = ? AND active = 1`,
  ).all(productId) as Array<{ unitName: string; conversionFactor: number }>;
}

export function getCustomerProductInsights(
  db: DB,
  customerId: string,
  opts: { days?: number | null } = {},
  now = new Date(),
): CustomerProductInsights {
  const exists = db.prepare('SELECT 1 FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId);
  if (!exists) throw new Error(`customer ${customerId} not found`);
  const days = opts.days == null ? null : Math.max(1, Math.min(3650, Math.trunc(opts.days)));
  const since = days == null ? null : new Date(now.getTime() - days * DAY_MS).toISOString();
  const prevSince = days == null ? null : new Date(now.getTime() - 2 * days * DAY_MS).toISOString();

  // Overall rhythm, independent of the period picked.
  const since30 = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const since60 = new Date(now.getTime() - 60 * DAY_MS).toISOString();
  const all = db.prepare(
    `SELECT COUNT(DISTINCT substr(created_at, 1, 10)) AS visits,
            MIN(created_at) AS firstAt, MAX(created_at) AS lastAt,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN total_pesewas ELSE 0 END), 0) AS spend30,
            COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN total_pesewas ELSE 0 END), 0) AS spendPrev30
       FROM sales WHERE customer_id = ? AND voided = 0`,
  ).get(since30, since60, since30, customerId) as { visits: number; firstAt: string | null; lastAt: string | null; spend30: number; spendPrev30: number };
  const ret = returnsByCustomer(db, since30, since60, customerId).get(customerId);
  const verdict = classifyActivity({
    visits: all.visits, firstPurchase: all.firstAt, lastPurchase: all.lastAt,
    spend30: all.spend30 - (ret?.spend30 ?? 0), spendPrev30: all.spendPrev30 - (ret?.spendPrev30 ?? 0),
  }, now);

  // Headline for the period.
  const period = db.prepare(
    `SELECT COUNT(DISTINCT substr(created_at, 1, 10)) AS visits, COALESCE(SUM(total_pesewas), 0) AS spend
       FROM sales WHERE customer_id = ? AND voided = 0 ${since ? 'AND created_at >= ?' : ''}`,
  ).get(customerId, ...(since ? [since] : [])) as { visits: number; spend: number };
  const periodReturns = db.prepare(
    `SELECT COALESCE(SUM(total_refund_pesewas), 0) AS n FROM customer_returns
      WHERE customer_id = ? ${since ? 'AND created_at >= ?' : ''}`,
  ).get(customerId, ...(since ? [since] : [])) as { n: number };
  const spend = period.spend - periodReturns.n;

  // Products in the period, with the period before for the trend.
  const current = productLines(db, customerId, since, null);
  const previous = since && prevSince ? productLines(db, customerId, prevSince, since) : null;
  const products: CustomerProductRow[] = [...current.values()]
    .filter((l) => l.canonical > 0 || l.spend > 0)
    .map((l) => ({
      productId: l.productId, name: l.name, sku: l.sku,
      quantityCanonical: l.canonical,
      quantityDisplay: formatStockInMixedUnits(l.canonical, unitsFor(db, l.productId)),
      spendPesewas: l.spend, timesBought: l.timesBought, lastBoughtAt: l.lastAt,
      previousSpendPesewas: previous ? (previous.get(l.productId)?.spend ?? 0) : null,
    }))
    .sort((a, b) => b.spendPesewas - a.spendPesewas || a.name.localeCompare(b.name));

  // Stopped buying: a regular product (3+ visits) the customer hasn't bought
  // for max(21, 2 × usual gap) days before their own last visit. Measured from
  // that visit, not today, so a customer who stopped coming altogether (that's
  // their status) doesn't list everything they ever bought.
  const stopAfter = Math.max(21, (verdict.usualGapDays ?? 14) * 2);
  const lastVisit = all.lastAt ? new Date(`${all.lastAt.slice(0, 10)}T00:00:00.000Z`) : now;
  const lifetime = productLines(db, customerId, null, null);
  const stoppedBuying: StoppedProductRow[] = [...lifetime.values()]
    .filter((l) => l.timesBought >= 3)
    .map((l) => ({
      productId: l.productId, name: l.name, timesBought: l.timesBought, lastBoughtAt: l.lastAt,
      daysSince: wholeDaysBetween(l.lastAt, now), lifetimeSpendPesewas: l.spend,
    }))
    .filter((l) => wholeDaysBetween(l.lastBoughtAt, lastVisit) > stopAfter)
    .sort((a, b) => b.lifetimeSpendPesewas - a.lifetimeSpendPesewas)
    .slice(0, 10);

  // Monthly spend, the last 12 calendar months.
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const firstMonth = `${months[0]}-01T00:00:00.000Z`;
  const salesByMonth = new Map((db.prepare(
    `SELECT substr(created_at, 1, 7) AS month, SUM(total_pesewas) AS n
       FROM sales WHERE customer_id = ? AND voided = 0 AND created_at >= ?
      GROUP BY month`,
  ).all(customerId, firstMonth) as Array<{ month: string; n: number }>).map((r) => [r.month, r.n]));
  const returnsByMonth = new Map((db.prepare(
    `SELECT substr(created_at, 1, 7) AS month, SUM(total_refund_pesewas) AS n
       FROM customer_returns WHERE customer_id = ? AND created_at >= ?
      GROUP BY month`,
  ).all(customerId, firstMonth) as Array<{ month: string; n: number }>).map((r) => [r.month, r.n]));

  return {
    customerId, days,
    status: verdict.status, usualGapDays: verdict.usualGapDays, lastPurchaseAt: all.lastAt,
    visits: period.visits, spendPesewas: spend,
    averagePerVisitPesewas: period.visits > 0 ? Math.round(spend / period.visits) : 0,
    products, stoppedBuying,
    monthly: months.map((month) => ({
      month, spendPesewas: (salesByMonth.get(month) ?? 0) - (returnsByMonth.get(month) ?? 0),
    })),
  };
}
