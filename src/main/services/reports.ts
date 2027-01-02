// Reports / dashboard service.
//
// Returns a single "overview snapshot" — six KPIs plus a few drill-down
// widgets (sparkline, top sellers, slow movers, recent stocktake variance).
// One query bundle per call so the renderer can paint the whole dashboard
// without N round-trips.
//
// Read-only. OWNER / FOUNDER / SUPERVISOR roles only — the dashboard
// exposes margin and supplier balances which cashiers shouldn't see.
//
// All money is integer pesewas. All dates here are computed in local time
// from the server clock so "today" / "this week" match what the shop's
// staff would call those windows. Edge cases at midnight roll naturally.

import type { Database as DB } from 'better-sqlite3';
import { DEFAULT_LOCATION_ID } from '../../shared/lib/constants.js';
import { extractInclusiveVat, inputTaxForCost, splitInclusiveVat, VAT_ENABLED, type VatBreakdown } from '../../shared/lib/vat.js';
import { listTaxPaymentsForPeriod, type TaxPaymentRow } from './taxPayments.js';
import { creditPrincipalExpr } from './customerCredit.js';
import { logAudit } from '../db/audit.js';
import { cashFromSales, cashMovedNet, cashRefunded } from './drawerCash.js';

const ALLOWED_ROLES = new Set(['OWNER', 'FOUNDER', 'SUPERVISOR']);

function requireReportsActor(db: DB, actorId: string): void {
  const w = db
    .prepare('SELECT role, active, deleted_at, terminated_at FROM workers WHERE id = ?')
    .get(actorId) as
    | { role: string; active: number; deleted_at: string | null; terminated_at: string | null }
    | undefined;
  if (!w || w.active !== 1 || w.deleted_at || w.terminated_at) {
    throw new Error('reports: actor not active');
  }
  if (!ALLOWED_ROLES.has(w.role)) {
    throw new Error(`reports: role ${w.role} not permitted (OWNER, FOUNDER, or SUPERVISOR required)`);
  }
}

// --- Date helpers (local time) -------------------------------------------

function localDateISO(d: Date): string {
  // YYYY-MM-DD in local time (not UTC) so "today" matches the wall clock.
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localStartOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

function localStartOfWeek(d: Date): Date {
  // Monday as week start (Ghana convention; matches most shop owners).
  const out = localStartOfDay(d);
  const dow = out.getDay(); // 0=Sun … 6=Sat
  const back = dow === 0 ? 6 : dow - 1;
  out.setDate(out.getDate() - back);
  return out;
}

function localStartOfMonth(d: Date): Date {
  const out = localStartOfDay(d);
  out.setDate(1);
  return out;
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

function pctChange(curr: number, prev: number): number | null {
  if (prev === 0) return curr === 0 ? 0 : null; // null = "no comparable previous period"
  return Math.round(((curr - prev) / Math.abs(prev)) * 10000) / 100;
}

// --- Tiny SQL helpers ----------------------------------------------------

interface SumRow { sumPesewas: number; sumCount: number }

function taxableFromInclusive(pesewas: number): number {
  if (!VAT_ENABLED) return Math.max(0, Math.round(pesewas));
  return extractInclusiveVat(Math.max(0, Math.round(pesewas))).taxablePesewas;
}

function taxableSql(expr: string): string {
  return VAT_ENABLED ? `ROUND((${expr}) * 10000.0 / 12000.0)` : `(${expr})`;
}

function lineNetRevenueSql(): string {
  if (!VAT_ENABLED) return 'sl.line_total_pesewas';
  return `CASE
            WHEN s.taxable_pesewas > 0 AND s.subtotal_pesewas > 0
              THEN ROUND(s.taxable_pesewas * sl.line_total_pesewas * 1.0 / s.subtotal_pesewas)
            ELSE ${taxableSql('sl.line_total_pesewas')}
          END`;
}

/** A sale line's cost: the exact valuation slice, falling back to the snapshot. */
const LINE_COST_SQL = `CASE WHEN sl.line_cogs_pesewas > 0 THEN sl.line_cogs_pesewas
                            ELSE sl.unit_cost_pesewas * sl.quantity END`;

function lineNetCogsSql(): string {
  return taxableSql(LINE_COST_SQL);
}

/**
 * Input tax inside the cost of goods sold, given the cost and its summed
 * per-line base (`lineNetCogsSql`). The no-VAT build claims none.
 */
function soldGoodsInputTax(costPesewas: number, taxablePesewas: number): VatBreakdown {
  return VAT_ENABLED ? splitInclusiveVat(costPesewas, taxablePesewas) : inputTaxForCost(costPesewas);
}

/**
 * Customer returns recorded between two instants, dated by the return (the
 * day the money went back), not by the original sale. `refundPesewas` is
 * VAT-inclusive like sales totals; `netRefundPesewas` and `netCostPesewas`
 * (the stock cost that came back) are after tax in the VAT build, like the
 * margin figures. Every revenue and margin figure below is net of these.
 */
function returnsBetween(db: DB, fromISO: string, toExclusiveISO: string): {
  refundPesewas: number; netRefundPesewas: number; netCostPesewas: number; count: number;
} {
  const refunds = db
    .prepare(
      `SELECT COALESCE(SUM(total_refund_pesewas), 0) AS refundPesewas,
              COALESCE(SUM(${taxableSql('total_refund_pesewas')}), 0) AS netRefundPesewas,
              COUNT(*) AS count
         FROM customer_returns
        WHERE created_at >= ? AND created_at < ?`,
    )
    .get(fromISO, toExclusiveISO) as { refundPesewas: number; netRefundPesewas: number; count: number };
  const cost = db
    .prepare(
      `SELECT COALESCE(SUM(${taxableSql('sm.total_value_pesewas')}), 0) AS netCostPesewas
         FROM customer_return_lines crl
         JOIN customer_returns cr ON cr.id = crl.return_id
         JOIN stock_movements sm ON sm.id = crl.stock_movement_id
        WHERE cr.created_at >= ? AND cr.created_at < ?`,
    )
    .get(fromISO, toExclusiveISO) as { netCostPesewas: number };
  return { ...refunds, netCostPesewas: cost.netCostPesewas };
}

/** Return lines as negative sold lines, for the per-product and per-category
 *  margin tables (two parameters: from, to-exclusive). */
function returnLinesProfitSql(): string {
  return `SELECT p.id AS productId, p.sku, p.name, p.category, p.brand,
                 -(crl.quantity * COALESCE(pu.conversion_factor, 1)) AS unitsSold,
                 -(${taxableSql('crl.line_total_pesewas')}) AS revenuePesewas,
                 -(${taxableSql('COALESCE(sm.total_value_pesewas, 0)')}) AS cogsPesewas
            FROM customer_return_lines crl
            JOIN customer_returns cr ON cr.id = crl.return_id
            JOIN products p ON p.id = crl.product_id
            LEFT JOIN product_units pu ON pu.id = crl.applies_to_unit_id
            LEFT JOIN stock_movements sm ON sm.id = crl.stock_movement_id
           WHERE cr.created_at >= ? AND cr.created_at < ?`;
}

/** Sales net of customer returns in the range; the count is of sales. */
function salesTotalsBetween(db: DB, fromISO: string, toExclusiveISO: string): SumRow {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(total_pesewas), 0) AS sumPesewas,
              COUNT(*)                         AS sumCount
         FROM sales
         WHERE voided = 0
           AND created_at >= ? AND created_at < ?`,
    )
    .get(fromISO, toExclusiveISO) as SumRow;
  return { ...r, sumPesewas: r.sumPesewas - returnsBetween(db, fromISO, toExclusiveISO).refundPesewas };
}

function marginTotalsBetween(db: DB, fromISO: string, toExclusiveISO: string): {
  revenuePesewas: number;
  cogsPesewas: number;
  marginPesewas: number;
} {
  // In the VAT build, margin is based on the shop's real economic value:
  // revenue after output tax, and cost after claimable input tax.
  const netRevenue = lineNetRevenueSql();
  const netCogs = lineNetCogsSql();
  const r = db
    .prepare(
      `WITH line_profit AS (
         SELECT ${netRevenue} AS revenuePesewas,
                ${netCogs} AS cogsPesewas
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
       )
       SELECT COALESCE(SUM(revenuePesewas), 0) AS revenuePesewas,
              COALESCE(SUM(cogsPesewas), 0) AS cogsPesewas,
              COALESCE(SUM(revenuePesewas - cogsPesewas), 0) AS marginPesewas
         FROM line_profit`,
    )
    .get(fromISO, toExclusiveISO) as { revenuePesewas: number; cogsPesewas: number; marginPesewas: number };
  const returns = returnsBetween(db, fromISO, toExclusiveISO);
  const revenuePesewas = r.revenuePesewas - returns.netRefundPesewas;
  const cogsPesewas = r.cogsPesewas - returns.netCostPesewas;
  return { revenuePesewas, cogsPesewas, marginPesewas: revenuePesewas - cogsPesewas };
}

// --- Public response shape -----------------------------------------------

export interface ReportsOverview {
  generatedAt: string;
  locationId: string;
  /** All currency below is integer pesewas. */
  revenue: {
    todayPesewas: number;
    thisWeekPesewas: number;
    thisMonthPesewas: number;
    /** Same window one period earlier. NULL if no comparable prior data. */
    yesterdayPesewas: number;
    lastWeekPesewas: number;
    lastMonthPesewas: number;
    /** % change vs previous period (e.g. +12.5 means +12.5%). NULL if prior was 0. */
    todayChangePct: number | null;
    thisWeekChangePct: number | null;
    thisMonthChangePct: number | null;
    numSalesToday: number;
    numSalesThisWeek: number;
    numSalesThisMonth: number;
  };
  margin: {
    revenuePesewas: number;             // this-month revenue
    cogsPesewas: number;
    grossMarginPesewas: number;
    grossMarginBps: number;             // basis points, 0..10000+. 1234 = 12.34%
    revenueLast30dPesewas: number;
    grossMarginLast30dPesewas: number;
    grossMarginLast30dBps: number;
  };
  cashPosition: {
    /** Expected cash sitting in open tills right now, summed across all open shifts. */
    openTillExpectedPesewas: number;
    /** Number of currently-open shifts. */
    openShifts: number;
    /** Last closed shift's variance (if any) — quick "is anyone short today?" tell. */
    lastClosedVariancePesewas: number | null;
    lastClosedAt: string | null;
  };
  receivables: {
    totalPesewas: number;
    bucket0_30Pesewas: number;
    bucket31_60Pesewas: number;
    bucket61_90Pesewas: number;
    bucket90PlusPesewas: number;
    /** Customer count with positive balance. */
    customerCount: number;
    overLimitCount: number;
  };
  payables: {
    totalOwedPesewas: number;
    supplierCount: number;
  };
  inventory: {
    /** SUM(stock_movements.quantity × products.cost_price_pesewas) at this location. */
    totalAtCostPesewas: number;
    /** Same units at current walk-in retail price. */
    totalAtRetailPesewas: number;
    activeSkuCount: number;
    belowReorderCount: number;
    stockoutCount: number;
  };
  /** Per-day revenue for the last 30 calendar days (oldest first). Days with
   *  no sales appear as 0 so the sparkline doesn't have gaps. */
  revenueSparkline: Array<{ date: string; pesewas: number }>;
  /** Top 5 products by revenue this week. */
  topSellersThisWeek: Array<{
    productId: string; sku: string; name: string;
    unitsSold: number; revenuePesewas: number;
  }>;
  /** Products with > 0 stock that haven't sold in the last 14 days. */
  slowMovers: Array<{
    productId: string; sku: string; name: string;
    unitsOnHand: number; daysSinceLastSale: number | null;
    stockValueAtCostPesewas: number;
  }>;
  /** Last 5 completed stocktakes with non-zero variance. */
  recentVarianceEvents: Array<{
    stocktakeId: string; completedAt: string;
    lossValuePesewas: number; foundValuePesewas: number;
    shrinkageRate: number | null;
    productsWithVariance: number;
  }>;
}

export interface ReportsTaxesInput {
  actorWorkerId: string;
  fromDate: string;
  toDate: string;
}

export interface ReportsTaxes {
  fromDate: string;
  toDate: string;
  salesInclusivePesewas: number;
  salesTaxablePesewas: number;
  outputVatPesewas: number;
  outputNhilPesewas: number;
  outputGetfundPesewas: number;
  outputTaxTotalPesewas: number;
  soldGoodsInclusiveCostPesewas: number;
  soldGoodsTaxableCostPesewas: number;
  purchaseInclusivePesewas: number;
  purchaseTaxablePesewas: number;
  inputVatPesewas: number;
  inputNhilPesewas: number;
  inputGetfundPesewas: number;
  inputTaxTotalPesewas: number;
  netVatPayablePesewas: number;
  taxPaidPesewas: number;
  taxBalancePesewas: number;
  saleCount: number;
  voidedSaleCount: number;
  voidedSalesInclusivePesewas: number;
  voidedOutputTaxTotalPesewas: number;
  supplierInvoiceCount: number;
  byDay: Array<{
    date: string;
    salesInclusivePesewas: number;
    outputTaxPesewas: number;
    voidedSalesInclusivePesewas: number;
    voidedOutputTaxPesewas: number;
    soldGoodsInclusiveCostPesewas: number;
    purchaseInclusivePesewas: number;
    inputTaxPesewas: number;
    netPayablePesewas: number;
  }>;
  voidedReceipts: Array<{
    saleId: string;
    saleAt: string;
    voidedAt: string;
    totalPesewas: number;
    outputTaxPesewas: number;
    voidReason: string | null;
    cashierName: string;
    voidedByName: string | null;
  }>;
  taxPayments: TaxPaymentRow[];
  supplierInputs: Array<{
    supplierId: string;
    supplierName: string;
    invoiceCount: number;
    purchaseInclusivePesewas: number;
    inputTaxPesewas: number;
  }>;
}

function assertDateOnly(label: string, value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must be YYYY-MM-DD`);
  }
}

function addOneDayISO(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function getTaxesReport(db: DB, input: ReportsTaxesInput): ReportsTaxes {
  requireReportsActor(db, input.actorWorkerId);
  assertDateOnly('fromDate', input.fromDate);
  assertDateOnly('toDate', input.toDate);
  if (input.toDate < input.fromDate) throw new Error('toDate must be on or after fromDate');

  const toExclusiveDate = addOneDayISO(input.toDate);

  const output = db
    .prepare(
      `SELECT COALESCE(SUM(total_pesewas), 0) AS salesInclusivePesewas,
              COALESCE(SUM(taxable_pesewas), 0) AS salesTaxablePesewas,
              COALESCE(SUM(vat_pesewas), 0) AS outputVatPesewas,
              COALESCE(SUM(nhil_pesewas), 0) AS outputNhilPesewas,
              COALESCE(SUM(getfund_pesewas), 0) AS outputGetfundPesewas,
              COUNT(*) AS saleCount
         FROM sales
         WHERE voided = 0
           AND date(created_at) >= ?
           AND date(created_at) < ?`,
    )
    .get(input.fromDate, toExclusiveDate) as {
      salesInclusivePesewas: number;
      salesTaxablePesewas: number;
      outputVatPesewas: number;
      outputNhilPesewas: number;
      outputGetfundPesewas: number;
      saleCount: number;
    };

  const voidedReceipts = db
    .prepare(
      `SELECT s.id AS saleId,
              s.created_at AS saleAt,
              s.voided_at AS voidedAt,
              s.total_pesewas AS totalPesewas,
              (s.vat_pesewas + s.nhil_pesewas + s.getfund_pesewas) AS outputTaxPesewas,
              s.void_reason AS voidReason,
              cashier.full_name AS cashierName,
              voider.full_name AS voidedByName
         FROM sales s
         JOIN workers cashier ON cashier.id = s.worker_id
         LEFT JOIN workers voider ON voider.id = s.voided_by
        WHERE s.voided = 1
          AND s.voided_at IS NOT NULL
          AND date(s.voided_at) >= ?
          AND date(s.voided_at) < ?
        ORDER BY s.voided_at DESC`,
    )
    .all(input.fromDate, toExclusiveDate) as Array<{
      saleId: string;
      saleAt: string;
      voidedAt: string;
      totalPesewas: number;
      outputTaxPesewas: number;
      voidReason: string | null;
      cashierName: string;
      voidedByName: string | null;
    }>;
  const voidedSalesInclusivePesewas = voidedReceipts.reduce((sum, r) => sum + r.totalPesewas, 0);
  const voidedOutputTaxTotalPesewas = voidedReceipts.reduce((sum, r) => sum + r.outputTaxPesewas, 0);

  const soldGoodsCost = db
    .prepare(
      `SELECT COALESCE(SUM(${LINE_COST_SQL}), 0) AS soldGoodsInclusiveCostPesewas,
              COALESCE(SUM(${lineNetCogsSql()}), 0) AS soldGoodsTaxableCostPesewas
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
        WHERE s.voided = 0
          AND date(s.created_at) >= ?
          AND date(s.created_at) < ?`,
    )
    .get(input.fromDate, toExclusiveDate) as {
      soldGoodsInclusiveCostPesewas: number;
      soldGoodsTaxableCostPesewas: number;
    };
  // Input tax is extracted per line and summed, the same way the sale journal
  // posts it, so the net VAT payable here equals the ledger's tax liability.
  const soldGoodsInput = soldGoodsInputTax(
    soldGoodsCost.soldGoodsInclusiveCostPesewas,
    soldGoodsCost.soldGoodsTaxableCostPesewas,
  );

  const inputRows = db
    .prepare(
      `SELECT si.id AS invoiceId, si.invoice_date AS invoiceDate,
              si.supplier_id AS supplierId, s.name AS supplierName,
              SUM(CASE
                    WHEN sil.landed_line_total_pesewas > 0 THEN sil.landed_line_total_pesewas
                    ELSE sil.line_total_pesewas + sil.allocated_transport_cost_pesewas + sil.allocated_loading_cost_pesewas
                  END) AS purchaseInclusivePesewas
         FROM supplier_invoice_lines sil
         JOIN supplier_invoices si ON si.id = sil.supplier_invoice_id
         JOIN suppliers s ON s.id = si.supplier_id
         WHERE si.status != 'VOID'
           AND si.invoice_date >= ?
           AND si.invoice_date < ?
         GROUP BY si.id, si.invoice_date, si.supplier_id, s.name`,
    )
    .all(input.fromDate, toExclusiveDate) as Array<{
      invoiceId: string;
      invoiceDate: string;
      supplierId: string;
      supplierName: string;
      purchaseInclusivePesewas: number;
    }>;

  let purchaseInclusivePesewas = 0;
  let purchaseTaxablePesewas = 0;
  let inputVatPesewas = 0;
  let inputNhilPesewas = 0;
  let inputGetfundPesewas = 0;
  const byDayMap = new Map<string, {
    date: string;
    salesInclusivePesewas: number;
    outputTaxPesewas: number;
    voidedSalesInclusivePesewas: number;
    voidedOutputTaxPesewas: number;
    soldGoodsInclusiveCostPesewas: number;
    purchaseInclusivePesewas: number;
    inputTaxPesewas: number;
    netPayablePesewas: number;
  }>();
  const supplierMap = new Map<string, {
    supplierId: string;
    supplierName: string;
    invoiceIds: Set<string>;
    purchaseInclusivePesewas: number;
    inputTaxPesewas: number;
  }>();

  function dayRow(date: string) {
    const existing = byDayMap.get(date);
    if (existing) return existing;
    const row = {
      date,
      salesInclusivePesewas: 0,
      outputTaxPesewas: 0,
      voidedSalesInclusivePesewas: 0,
      voidedOutputTaxPesewas: 0,
      soldGoodsInclusiveCostPesewas: 0,
      purchaseInclusivePesewas: 0,
      inputTaxPesewas: 0,
      netPayablePesewas: 0,
    };
    byDayMap.set(date, row);
    return row;
  }

  const outputDays = db
    .prepare(
      `SELECT date(created_at) AS date,
              COALESCE(SUM(total_pesewas), 0) AS salesInclusivePesewas,
              COALESCE(SUM(vat_pesewas + nhil_pesewas + getfund_pesewas), 0) AS outputTaxPesewas
         FROM sales
         WHERE voided = 0
           AND date(created_at) >= ?
           AND date(created_at) < ?
         GROUP BY date(created_at)
         ORDER BY date(created_at) ASC`,
    )
    .all(input.fromDate, toExclusiveDate) as Array<{ date: string; salesInclusivePesewas: number; outputTaxPesewas: number }>;
  for (const row of outputDays) {
    const d = dayRow(row.date);
    d.salesInclusivePesewas = row.salesInclusivePesewas;
    d.outputTaxPesewas = row.outputTaxPesewas;
  }

  for (const row of voidedReceipts) {
    const d = dayRow(row.voidedAt.slice(0, 10));
    d.voidedSalesInclusivePesewas += row.totalPesewas;
    d.voidedOutputTaxPesewas += row.outputTaxPesewas;
  }

  const soldGoodsDays = db
    .prepare(
      `SELECT date(s.created_at) AS date,
              COALESCE(SUM(${LINE_COST_SQL}), 0) AS soldGoodsInclusiveCostPesewas,
              COALESCE(SUM(${lineNetCogsSql()}), 0) AS soldGoodsTaxableCostPesewas
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
        WHERE s.voided = 0
          AND date(s.created_at) >= ?
          AND date(s.created_at) < ?
        GROUP BY date(s.created_at)
        ORDER BY date(s.created_at) ASC`,
    )
    .all(input.fromDate, toExclusiveDate) as Array<{
      date: string;
      soldGoodsInclusiveCostPesewas: number;
      soldGoodsTaxableCostPesewas: number;
    }>;
  for (const row of soldGoodsDays) {
    const d = dayRow(row.date);
    d.soldGoodsInclusiveCostPesewas = row.soldGoodsInclusiveCostPesewas;
    d.inputTaxPesewas = row.soldGoodsInclusiveCostPesewas - row.soldGoodsTaxableCostPesewas;
  }

  for (const row of inputRows) {
    const breakdown = inputTaxForCost(row.purchaseInclusivePesewas);
    const inputTax = breakdown.vatPesewas + breakdown.nhilPesewas + breakdown.getfundPesewas;
    purchaseInclusivePesewas += row.purchaseInclusivePesewas;
    purchaseTaxablePesewas += breakdown.taxablePesewas;
    inputVatPesewas += breakdown.vatPesewas;
    inputNhilPesewas += breakdown.nhilPesewas;
    inputGetfundPesewas += breakdown.getfundPesewas;

    // Purchases are shown for reference only. Input tax is claimed on goods
    // sold (above), so adding it here as well counted it twice on any day with
    // both sales and a supplier invoice.
    const d = dayRow(row.invoiceDate);
    d.purchaseInclusivePesewas += row.purchaseInclusivePesewas;

    const key = row.supplierId;
    const supplier = supplierMap.get(key) ?? {
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      invoiceIds: new Set<string>(),
      purchaseInclusivePesewas: 0,
      inputTaxPesewas: 0,
    };
    supplier.invoiceIds.add(row.invoiceId);
    supplier.purchaseInclusivePesewas += row.purchaseInclusivePesewas;
    supplier.inputTaxPesewas += inputTax;
    supplierMap.set(key, supplier);
  }

  for (const d of byDayMap.values()) {
    d.netPayablePesewas = d.outputTaxPesewas - d.inputTaxPesewas;
  }

  const outputTaxTotalPesewas = output.outputVatPesewas + output.outputNhilPesewas + output.outputGetfundPesewas;
  const inputTaxTotalPesewas = soldGoodsInput.vatPesewas + soldGoodsInput.nhilPesewas + soldGoodsInput.getfundPesewas;
  const netVatPayablePesewas = outputTaxTotalPesewas - inputTaxTotalPesewas;
  const taxPayments = listTaxPaymentsForPeriod(db, {
    locationId: DEFAULT_LOCATION_ID,
    fromDate: input.fromDate,
    toDate: input.toDate,
  });
  const taxPaidPesewas = taxPayments.reduce((sum, p) => sum + p.amountPesewas, 0);

  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    salesInclusivePesewas: output.salesInclusivePesewas,
    salesTaxablePesewas: output.salesTaxablePesewas,
    outputVatPesewas: output.outputVatPesewas,
    outputNhilPesewas: output.outputNhilPesewas,
    outputGetfundPesewas: output.outputGetfundPesewas,
    outputTaxTotalPesewas,
    soldGoodsInclusiveCostPesewas: soldGoodsCost.soldGoodsInclusiveCostPesewas,
    soldGoodsTaxableCostPesewas: soldGoodsInput.taxablePesewas,
    purchaseInclusivePesewas,
    purchaseTaxablePesewas,
    inputVatPesewas: soldGoodsInput.vatPesewas,
    inputNhilPesewas: soldGoodsInput.nhilPesewas,
    inputGetfundPesewas: soldGoodsInput.getfundPesewas,
    inputTaxTotalPesewas,
    netVatPayablePesewas,
    taxPaidPesewas,
    // Without VAT there is no VAT bill for a tax payment to settle or overpay.
    taxBalancePesewas: VAT_ENABLED ? netVatPayablePesewas - taxPaidPesewas : 0,
    saleCount: output.saleCount,
    voidedSaleCount: voidedReceipts.length,
    voidedSalesInclusivePesewas,
    voidedOutputTaxTotalPesewas,
    supplierInvoiceCount: inputRows.length,
    byDay: Array.from(byDayMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    voidedReceipts,
    taxPayments,
    supplierInputs: Array.from(supplierMap.values())
      .map((s) => ({
        supplierId: s.supplierId,
        supplierName: s.supplierName,
        invoiceCount: s.invoiceIds.size,
        purchaseInclusivePesewas: s.purchaseInclusivePesewas,
        inputTaxPesewas: s.inputTaxPesewas,
      }))
      .sort((a, b) => b.inputTaxPesewas - a.inputTaxPesewas),
  };
}

export interface GetReportsOverviewInput {
  actorWorkerId: string;
  locationId?: string;
  /** Date the dashboard treats as "today" (default = server local date). Test hook. */
  asOfDateISO?: string;
}

export function getReportsOverview(db: DB, input: GetReportsOverviewInput): ReportsOverview {
  requireReportsActor(db, input.actorWorkerId);

  const locationId = input.locationId ?? DEFAULT_LOCATION_ID;
  const now = input.asOfDateISO ? new Date(`${input.asOfDateISO}T12:00:00`) : new Date();

  // --- Window boundaries -------------------------------------------------
  const startToday = localStartOfDay(now);
  const startTomorrow = addDays(startToday, 1);
  const startYesterday = addDays(startToday, -1);
  const startWeek = localStartOfWeek(now);
  const startLastWeek = addDays(startWeek, -7);
  const startMonth = localStartOfMonth(now);
  // Previous month: drop one month, keeping day=1
  const startLastMonth = new Date(startMonth);
  startLastMonth.setMonth(startLastMonth.getMonth() - 1);
  const start30dAgo = addDays(startToday, -30);

  const iso = (d: Date) => d.toISOString();

  // --- 1. Revenue --------------------------------------------------------
  const today = salesTotalsBetween(db, iso(startToday), iso(startTomorrow));
  const yest = salesTotalsBetween(db, iso(startYesterday), iso(startToday));
  const week = salesTotalsBetween(db, iso(startWeek), iso(startTomorrow));
  const lastWeek = salesTotalsBetween(db, iso(startLastWeek), iso(startWeek));
  const month = salesTotalsBetween(db, iso(startMonth), iso(startTomorrow));
  const lastMonth = salesTotalsBetween(db, iso(startLastMonth), iso(startMonth));

  // --- 2. Margin ---------------------------------------------------------
  const marginMonth = marginTotalsBetween(db, iso(startMonth), iso(startTomorrow));
  const margin30d = marginTotalsBetween(db, iso(start30dAgo), iso(startTomorrow));

  // --- 3. Cash position --------------------------------------------------
  // For each currently-open shift: expected = opening_cash + cash sales +
  // overpayments - cash drops - cash expenses. We approximate via
  // (opening_cash + cash sales during shift - drops - expenses). This is
  // the same intent as cashDrops.getExpectedCash but inlined for the bundle.
  const openShiftsRow = db
    .prepare(
      `SELECT s.id, s.opening_cash_pesewas AS openingCashPesewas, s.opened_at
         FROM shifts s
         WHERE s.closed_at IS NULL AND s.location_id = ?`,
    )
    .all(locationId) as Array<{ id: string; openingCashPesewas: number; opened_at: string }>;

  let openTillExpected = 0;
  for (const s of openShiftsRow) {
    // Tender-by-tender, not sale-by-sale: a split 70 cash + 30 MoMo sale
    // contributes 70 to cashSales, not the full 100. Matches the same
    // accounting fix applied in byPaymentMethod / computeAndCloseShift.
    const cashSales = { s: cashFromSales(db, s.id) - cashRefunded(db, s.id) };
    // Customers paying down their credit balances in cash inflate the till
    // during the shift. Must be added here so the "Cash in tills" KPI on
    // the home Overview matches what computeAndCloseShift will compute on
    // close. RETURN_CREDIT (synthetic) and MOMO/BANK are excluded.
    const debtPaymentsCash = db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS s FROM customer_payments
           WHERE shift_id = ? AND payment_method = 'CASH'`,
      )
      .get(s.id) as { s: number };
    const drops = db
      .prepare(
        `SELECT COALESCE(SUM(counted_pesewas), 0) AS s FROM cash_counts
           WHERE shift_id = ? AND count_type = 'CASH_DROP'`,
      )
      .get(s.id) as { s: number };
    const expenses = db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS s FROM petty_cash_expenses
           WHERE shift_id = ?`,
      )
      .get(s.id) as { s: number };
    const taxPaymentsCash = db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS s FROM tax_payments
           WHERE shift_id = ? AND payment_method = 'CASH'`,
      )
      .get(s.id) as { s: number };
    openTillExpected +=
      s.openingCashPesewas + cashSales.s + debtPaymentsCash.s - drops.s - expenses.s - taxPaymentsCash.s
      + cashMovedNet(db, s.id);
  }

  const lastClosed = db
    .prepare(
      `SELECT cash_variance_pesewas AS variance, closed_at
         FROM shifts
         WHERE closed_at IS NOT NULL AND location_id = ? AND closed_uncounted = 0
         ORDER BY closed_at DESC LIMIT 1`,
    )
    .get(locationId) as { variance: number | null; closed_at: string } | undefined;

  // --- 4. Receivables (credit aging) -------------------------------------
  // We compute aging from the open credit sales themselves: each sale's
  // outstanding amount goes into the bucket matching its age. Customer
  // balance cache is reliable for the total but doesn't give us age, so we
  // re-derive from sales for the bucket split.
  //
  // Outstanding = (sum of CREDIT tenders on the sale) − (allocations paid
  // against the sale). The credit-tender sum replaces sale.total_pesewas
  // for the same reason completeSale now bumps balance by the credit
  // portion only: on a CASH 100 + CREDIT 500 sale, only the 500 is owed.
  const openCredit = db
    .prepare(
      `SELECT s.created_at,
              COALESCE((SELECT SUM(amount_pesewas)
                          FROM sale_payments
                          WHERE sale_id = s.id AND payment_method = 'CREDIT'), 0)
                - COALESCE((SELECT SUM(amount_pesewas)
                              FROM customer_payment_allocations
                              WHERE sale_id = s.id), 0) AS outstanding
         FROM sales s
         WHERE s.is_credit = 1 AND s.voided = 0`,
    )
    .all() as Array<{ created_at: string; outstanding: number }>;

  let recBucket0 = 0, recBucket1 = 0, recBucket2 = 0, recBucket3 = 0;
  const nowMs = now.getTime();
  for (const row of openCredit) {
    if (row.outstanding <= 0) continue;
    const ageDays = Math.max(0, Math.floor((nowMs - new Date(row.created_at).getTime()) / 86_400_000));
    if (ageDays <= 30) recBucket0 += row.outstanding;
    else if (ageDays <= 60) recBucket1 += row.outstanding;
    else if (ageDays <= 90) recBucket2 += row.outstanding;
    else recBucket3 += row.outstanding;
  }
  const receivablesTotal = recBucket0 + recBucket1 + recBucket2 + recBucket3;

  const customerCounts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN current_balance_pesewas > 0 THEN 1 ELSE 0 END) AS withBalance,
         SUM(CASE WHEN credit_limit_pesewas > 0 AND current_balance_pesewas >= credit_limit_pesewas THEN 1 ELSE 0 END) AS overLimit
       FROM customers WHERE deleted_at IS NULL`,
    )
    .get() as { withBalance: number; overLimit: number };

  // --- 5. Payables -------------------------------------------------------
  // suppliers.current_balance_pesewas: positive = we owe them. Stock
  // receipts increment it by the receipt value; supplier payments decrement
  // it. Receipts recorded before that wiring landed aren't reflected.
  const payables = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN current_balance_pesewas > 0 THEN current_balance_pesewas ELSE 0 END), 0)
                AS totalOwed,
              SUM(CASE WHEN current_balance_pesewas > 0 THEN 1 ELSE 0 END) AS supplierCount
         FROM suppliers
         WHERE deleted_at IS NULL`,
    )
    .get() as { totalOwed: number; supplierCount: number };

  // --- 6. Inventory value ------------------------------------------------
  // Sum per-product (units on hand × current cost_price_pesewas / walk_in).
  // stock_movements.quantity is signed; SUM gives net on-hand. Filter to the
  // requested location.
  const invRows = db
    .prepare(
      `SELECT p.id, p.cost_price_pesewas AS costEach, p.walk_in_price_pesewas AS retailEach,
              p.reorder_threshold AS reorderThreshold,
              COALESCE(SUM(sm.quantity), 0) AS onHand
         FROM products p
         LEFT JOIN stock_movements sm
           ON sm.product_id = p.id AND sm.location_id = ?
         WHERE p.deleted_at IS NULL AND p.active = 1
         GROUP BY p.id`,
    )
    .all(locationId) as Array<{ id: string; costEach: number; retailEach: number; reorderThreshold: number; onHand: number }>;

  let invAtCost = 0, invAtRetail = 0, belowReorder = 0, stockout = 0;
  for (const r of invRows) {
    if (r.onHand > 0) {
      invAtCost += r.onHand * taxableFromInclusive(r.costEach);
      invAtRetail += r.onHand * taxableFromInclusive(r.retailEach);
    }
    if (r.onHand <= 0) stockout++;
    else if (r.reorderThreshold > 0 && r.onHand <= r.reorderThreshold) belowReorder++;
  }

  // --- 7. Revenue sparkline (last 30 days) -------------------------------
  const sparkRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS d,
              SUM(total_pesewas) AS p
         FROM sales
         WHERE voided = 0
           AND created_at >= ? AND created_at < ?
         GROUP BY date(created_at, 'localtime')
         ORDER BY d`,
    )
    .all(iso(start30dAgo), iso(startTomorrow)) as Array<{ d: string; p: number }>;
  const sparkMap = new Map(sparkRows.map((r) => [r.d, r.p]));
  const sparkline: Array<{ date: string; pesewas: number }> = [];
  for (let i = 30; i >= 1; i--) {
    const d = addDays(startToday, -i + 1);
    const key = localDateISO(d);
    sparkline.push({ date: key, pesewas: sparkMap.get(key) ?? 0 });
  }

  // --- 8. Top sellers this week ------------------------------------------
  // sale_lines.quantity is in the SOLD unit (2 CRATE, 5 BOTTLE); scale by the
  // applied unit's conversion factor so unitsSold is canonical and crates
  // don't count the same as single bottles.
  const topSellers = db
    .prepare(
      `SELECT p.id AS productId, p.sku, p.name,
              SUM(sl.quantity * COALESCE(pu.conversion_factor, 1)) AS unitsSold,
              SUM(sl.line_total_pesewas) AS revenuePesewas
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
         JOIN products p ON p.id = sl.product_id
         LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
         WHERE s.voided = 0
           AND s.created_at >= ? AND s.created_at < ?
         GROUP BY p.id
         ORDER BY revenuePesewas DESC
         LIMIT 5`,
    )
    .all(iso(startWeek), iso(startTomorrow)) as ReportsOverview['topSellersThisWeek'];

  // --- 9. Slow movers (positive stock, no sale in 14d) -------------------
  const start14dAgo = addDays(startToday, -14);
  const slow = db
    .prepare(
      `SELECT p.id AS productId, p.sku, p.name,
              p.cost_price_pesewas AS costEach,
              COALESCE(SUM(sm.quantity), 0) AS unitsOnHand,
              (SELECT MAX(s.created_at)
                 FROM sale_lines sl
                 JOIN sales s ON s.id = sl.sale_id
                 WHERE sl.product_id = p.id AND s.voided = 0) AS lastSaleAt
         FROM products p
         LEFT JOIN stock_movements sm
           ON sm.product_id = p.id AND sm.location_id = ?
         WHERE p.deleted_at IS NULL AND p.active = 1
         GROUP BY p.id
         HAVING unitsOnHand > 0
            AND (lastSaleAt IS NULL OR lastSaleAt < ?)
         ORDER BY unitsOnHand * p.cost_price_pesewas DESC
         LIMIT 5`,
    )
    .all(locationId, iso(start14dAgo)) as Array<{
      productId: string; sku: string; name: string;
      costEach: number; unitsOnHand: number; lastSaleAt: string | null;
    }>;
  const slowMovers = slow.map((r) => ({
    productId: r.productId, sku: r.sku, name: r.name,
    unitsOnHand: r.unitsOnHand,
    daysSinceLastSale: r.lastSaleAt
      ? Math.max(0, Math.floor((nowMs - new Date(r.lastSaleAt).getTime()) / 86_400_000))
      : null,
    stockValueAtCostPesewas: r.unitsOnHand * taxableFromInclusive(r.costEach),
  }));

  // --- 10. Recent stocktake variance events ------------------------------
  const recentVar = db
    .prepare(
      `SELECT id AS stocktakeId, completed_at AS completedAt,
              total_loss_value_pesewas AS lossValuePesewas,
              total_found_value_pesewas AS foundValuePesewas,
              shrinkage_rate AS shrinkageRate,
              products_with_variance AS productsWithVariance
         FROM stocktake_events
         WHERE status = 'COMPLETED'
           AND (total_loss_value_pesewas > 0 OR total_found_value_pesewas > 0)
         ORDER BY completed_at DESC
         LIMIT 5`,
    )
    .all() as ReportsOverview['recentVarianceEvents'];

  // --- Pack response -----------------------------------------------------

  const monthRev = marginMonth.revenuePesewas;
  const monthGmBps = monthRev > 0
    ? Math.round((marginMonth.marginPesewas / monthRev) * 10000)
    : 0;
  const rev30d = margin30d.revenuePesewas;
  const gm30dBps = rev30d > 0
    ? Math.round((margin30d.marginPesewas / rev30d) * 10000)
    : 0;

  return {
    generatedAt: new Date().toISOString(),
    locationId,
    revenue: {
      todayPesewas: today.sumPesewas,
      thisWeekPesewas: week.sumPesewas,
      thisMonthPesewas: month.sumPesewas,
      yesterdayPesewas: yest.sumPesewas,
      lastWeekPesewas: lastWeek.sumPesewas,
      lastMonthPesewas: lastMonth.sumPesewas,
      todayChangePct: pctChange(today.sumPesewas, yest.sumPesewas),
      thisWeekChangePct: pctChange(week.sumPesewas, lastWeek.sumPesewas),
      thisMonthChangePct: pctChange(month.sumPesewas, lastMonth.sumPesewas),
      numSalesToday: today.sumCount,
      numSalesThisWeek: week.sumCount,
      numSalesThisMonth: month.sumCount,
    },
    margin: {
      revenuePesewas: monthRev,
      cogsPesewas: marginMonth.cogsPesewas,
      grossMarginPesewas: marginMonth.marginPesewas,
      grossMarginBps: monthGmBps,
      revenueLast30dPesewas: rev30d,
      grossMarginLast30dPesewas: margin30d.marginPesewas,
      grossMarginLast30dBps: gm30dBps,
    },
    cashPosition: {
      openTillExpectedPesewas: openTillExpected,
      openShifts: openShiftsRow.length,
      lastClosedVariancePesewas: lastClosed?.variance ?? null,
      lastClosedAt: lastClosed?.closed_at ?? null,
    },
    receivables: {
      totalPesewas: receivablesTotal,
      bucket0_30Pesewas: recBucket0,
      bucket31_60Pesewas: recBucket1,
      bucket61_90Pesewas: recBucket2,
      bucket90PlusPesewas: recBucket3,
      customerCount: customerCounts.withBalance ?? 0,
      overLimitCount: customerCounts.overLimit ?? 0,
    },
    payables: {
      totalOwedPesewas: payables.totalOwed,
      supplierCount: payables.supplierCount ?? 0,
    },
    inventory: {
      totalAtCostPesewas: invAtCost,
      totalAtRetailPesewas: invAtRetail,
      activeSkuCount: invRows.length,
      belowReorderCount: belowReorder,
      stockoutCount: stockout,
    },
    revenueSparkline: sparkline,
    topSellersThisWeek: topSellers,
    slowMovers,
    recentVarianceEvents: recentVar,
  };
}

// =========================================================================
// Pass 2 reports — Sales, Margin, Inventory
// =========================================================================
//
// Each takes a date window (Pass 1's "asOfDate" is always now; here the
// caller supplies fromDate/toDate as inclusive YYYY-MM-DD). All three
// require the same role gate as the overview.

function dateRangeToISO(fromDate: string, toDate: string): { fromISO: string; toExclusiveISO: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
    throw new Error("date range must be YYYY-MM-DD");
  }
  if (toDate < fromDate) throw new Error("toDate before fromDate");
  // Convert to local-time boundaries: [from 00:00 local, to+1 00:00 local).
  const [fy, fm, fd] = fromDate.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = toDate.split('-').map(Number) as [number, number, number];
  const fromMidnightLocal = new Date(fy, fm - 1, fd, 0, 0, 0, 0);
  const toExclusiveLocal = new Date(ty, tm - 1, td + 1, 0, 0, 0, 0);
  return { fromISO: fromMidnightLocal.toISOString(), toExclusiveISO: toExclusiveLocal.toISOString() };
}

// --- Sales report --------------------------------------------------------

export type GroupBy = 'day' | 'week' | 'month';

export interface SalesReportInput {
  actorWorkerId: string;
  fromDate: string;   // YYYY-MM-DD inclusive
  toDate: string;     // YYYY-MM-DD inclusive
  groupBy: GroupBy;
}

export interface SalesReportBucket {
  /** YYYY-MM-DD for day, YYYY-Www for week (ISO-ish), YYYY-MM for month. */
  bucket: string;
  /** Sales less the returns made in this period. */
  revenuePesewas: number;
  returnsPesewas: number;
  numSales: number;
  numUniqueCustomers: number;
  walkInPesewas: number;
  wholesalePesewas: number;
  routePesewas: number;
  /** "Avg basket" = sales before returns / numSales. NULL if no sales. */
  avgBasketPesewas: number | null;
}

export interface SalesByChannel { channel: string; revenuePesewas: number; numSales: number }
export interface SalesByPaymentMethod { method: string; revenuePesewas: number; numSales: number }
export interface SalesByCashier {
  workerId: string; workerName: string;
  revenuePesewas: number; numSales: number;
  voidedCount: number;
}

export interface SalesReportResult {
  fromDate: string;
  toDate: string;
  groupBy: GroupBy;
  /** Sales less customer returns. */
  totalRevenuePesewas: number;
  /** Sales before returns: the base for the channel/method/cashier splits. */
  totalGrossSalesPesewas: number;
  totalReturnsPesewas: number;
  totalNumReturns: number;
  totalNumSales: number;
  totalUniqueCustomers: number;
  totalAvgBasketPesewas: number | null;
  buckets: SalesReportBucket[];
  byChannel: SalesByChannel[];
  byPaymentMethod: SalesByPaymentMethod[];
  byCashier: SalesByCashier[];
}

export interface GraphsReportInput {
  actorWorkerId: string;
  fromDate: string;
  toDate: string;
}

export interface GraphsReportResult {
  fromDate: string;
  toDate: string;
  totals: {
    revenuePesewas: number;
    netProfitPesewas: number;
    taxPayablePesewas: number;
    expensesPesewas: number;
    drawingsPesewas: number;
    supplierPaymentsPesewas: number;
    taxPaidPesewas: number;
    creditOutstandingPesewas: number;
    stockAtCostPesewas: number;
    numSales: number;
  };
  series: Array<{
    date: string;
    revenuePesewas: number;
    netProfitPesewas: number;
    taxPayablePesewas: number;
    expensesPesewas: number;
    drawingsPesewas: number;
    supplierPaymentsPesewas: number;
    numSales: number;
  }>;
  /** The same number of days just before (a week back for 7 days or fewer, so
   *  weekdays line up). Its series lines up with `series` by position. */
  previous: {
    fromDate: string; toDate: string;
    revenuePesewas: number; netProfitPesewas: number; numSales: number;
    revenueChangePct: number | null; netProfitChangePct: number | null; numSalesChangePct: number | null;
    series: Array<{ date: string; revenuePesewas: number; netProfitPesewas: number }>;
  };
  /** Sales by local weekday (0 = Sunday) and hour. */
  busyHours: Array<{ weekday: number; hour: number; numSales: number; revenuePesewas: number }>;
  topProductsByProfit: Array<{
    productId: string; sku: string; name: string; category: string;
    unitsSold: number; revenuePesewas: number; grossProfitPesewas: number; marginBps: number;
  }>;
  categoryProfit: Array<{
    category: string; revenuePesewas: number; grossProfitPesewas: number; marginBps: number;
  }>;
  slowStock: Array<{
    productId: string; sku: string; name: string; category: string;
    unitsOnHand: number; stockValuePesewas: number; daysSinceLastSale: number | null;
  }>;
  customerValue: Array<{
    customerId: string; name: string; revenuePesewas: number; numSales: number;
    avgBasketPesewas: number; lastPurchaseAt: string; abcClass: 'A' | 'B' | 'C';
  }>;
  creditAging: Array<{ bucket: string; amountPesewas: number; customerCount: number }>;
  expensesByCategory: Array<{ category: string; amountPesewas: number }>;
  drawingsByCategory: Array<{ category: string; amountPesewas: number }>;
  moneyOut: Array<{ kind: string; amountPesewas: number }>;
  stockoutForecast: Array<{
    productId: string; sku: string; name: string; category: string;
    unitsOnHand: number; unitsSold: number; avgDailyUnitsSold: number;
    daysCover: number | null; reorderThreshold: number; stockValuePesewas: number;
  }>;
  cashVarianceByWorker: Array<{
    workerId: string; workerName: string; closedShifts: number;
    netVariancePesewas: number; totalAbsoluteVariancePesewas: number;
    avgAbsoluteVariancePesewas: number; worstShortPesewas: number; worstOverPesewas: number;
  }>;
  deliveryByDay: Array<{
    date: string; deliveredCount: number; failedCount: number;
    deliveryFeePesewas: number; deliveryCostPesewas: number; deliveryProfitPesewas: number;
  }>;
  deliveryByDriver: Array<{
    driverId: string; driverName: string; deliveredCount: number; failedCount: number;
    deliveryFeePesewas: number; deliveryCostPesewas: number; deliveryProfitPesewas: number;
  }>;
}

type DailySales = Pick<GraphsReportResult['series'][number],
  'revenuePesewas' | 'netProfitPesewas' | 'taxPayablePesewas' | 'numSales'>;

/** Revenue, gross profit and net sales tax per local day. Revenue and profit
 *  are net of customer returns, on the day of the return, like every report. */
function dailySalesFigures(db: DB, fromISO: string, toExclusiveISO: string): Map<string, DailySales> {
  const out = new Map<string, DailySales>();
  const day = (date: string): DailySales => {
    let d = out.get(date);
    if (!d) {
      d = { revenuePesewas: 0, netProfitPesewas: 0, taxPayablePesewas: 0, numSales: 0 };
      out.set(date, d);
    }
    return d;
  };

  const saleRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS date,
              COALESCE(SUM(total_pesewas), 0) AS revenuePesewas,
              COUNT(*) AS numSales,
              COALESCE(SUM(vat_pesewas + nhil_pesewas + getfund_pesewas), 0) AS outputTaxPesewas
         FROM sales
        WHERE voided = 0
          AND created_at >= ? AND created_at < ?
        GROUP BY date(created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{
      date: string; revenuePesewas: number; numSales: number; outputTaxPesewas: number;
    }>;
  for (const row of saleRows) {
    const d = day(row.date);
    d.revenuePesewas = row.revenuePesewas;
    d.numSales = row.numSales;
    d.taxPayablePesewas += row.outputTaxPesewas;
  }

  const profitRows = db
    .prepare(
      `SELECT date(s.created_at, 'localtime') AS date,
              COALESCE(SUM(${lineNetRevenueSql()} - ${lineNetCogsSql()}), 0) AS netProfitPesewas,
              COALESCE(SUM(${LINE_COST_SQL}), 0) AS soldGoodsInclusiveCostPesewas,
              COALESCE(SUM(${lineNetCogsSql()}), 0) AS soldGoodsTaxableCostPesewas
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
        WHERE s.voided = 0
          AND s.created_at >= ? AND s.created_at < ?
        GROUP BY date(s.created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{
      date: string;
      netProfitPesewas: number;
      soldGoodsInclusiveCostPesewas: number;
      soldGoodsTaxableCostPesewas: number;
    }>;
  for (const row of profitRows) {
    const d = day(row.date);
    d.netProfitPesewas = row.netProfitPesewas;
    d.taxPayablePesewas -= row.soldGoodsInclusiveCostPesewas - row.soldGoodsTaxableCostPesewas;
  }

  const refundRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS date,
              SUM(total_refund_pesewas) AS refundPesewas,
              SUM(${taxableSql('total_refund_pesewas')}) AS netRefundPesewas
         FROM customer_returns
        WHERE created_at >= ? AND created_at < ?
        GROUP BY date(created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ date: string; refundPesewas: number; netRefundPesewas: number }>;
  for (const row of refundRows) {
    const d = day(row.date);
    d.revenuePesewas -= row.refundPesewas;
    d.netProfitPesewas -= row.netRefundPesewas;
  }

  const returnedCostRows = db
    .prepare(
      `SELECT date(cr.created_at, 'localtime') AS date,
              SUM(${taxableSql('sm.total_value_pesewas')}) AS netCostPesewas
         FROM customer_return_lines crl
         JOIN customer_returns cr ON cr.id = crl.return_id
         JOIN stock_movements sm ON sm.id = crl.stock_movement_id
        WHERE cr.created_at >= ? AND cr.created_at < ?
        GROUP BY date(cr.created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ date: string; netCostPesewas: number }>;
  for (const row of returnedCostRows) day(row.date).netProfitPesewas += row.netCostPesewas;

  return out;
}

function shiftDate(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** What a report period is compared with: as many days, straight before it.
 *  A week or less steps back 7 days so a Saturday is set against a Saturday. */
function previousPeriod(fromDate: string, days: number): { fromDate: string; toDate: string } {
  const start = shiftDate(fromDate, -Math.max(7, days));
  return { fromDate: start, toDate: shiftDate(start, days - 1) };
}

export function getGraphsReport(db: DB, input: GraphsReportInput): GraphsReportResult {
  requireReportsActor(db, input.actorWorkerId);
  const { fromISO, toExclusiveISO } = dateRangeToISO(input.fromDate, input.toDate);
  const from = new Date(`${input.fromDate}T00:00:00.000Z`);
  const to = new Date(`${input.toDate}T00:00:00.000Z`);
  const dayMs = 86_400_000;
  const days = Math.max(1, Math.floor((to.getTime() - from.getTime()) / dayMs) + 1);

  const series = new Map<string, GraphsReportResult['series'][number]>();
  for (let i = 0; i < days; i++) {
    const d = new Date(from.getTime() + i * dayMs).toISOString().slice(0, 10);
    series.set(d, {
      date: d,
      revenuePesewas: 0,
      netProfitPesewas: 0,
      taxPayablePesewas: 0,
      expensesPesewas: 0,
      drawingsPesewas: 0,
      supplierPaymentsPesewas: 0,
      numSales: 0,
    });
  }

  for (const [date, day] of dailySalesFigures(db, fromISO, toExclusiveISO)) {
    const d = series.get(date);
    if (d) Object.assign(d, day);
  }

  const previousRange = previousPeriod(input.fromDate, days);
  const previousISO = dateRangeToISO(previousRange.fromDate, previousRange.toDate);
  const previousDays = dailySalesFigures(db, previousISO.fromISO, previousISO.toExclusiveISO);
  const previousSeries = Array.from({ length: days }, (_, i) => {
    const date = shiftDate(previousRange.fromDate, i);
    const day = previousDays.get(date);
    return {
      date,
      revenuePesewas: day?.revenuePesewas ?? 0,
      netProfitPesewas: day?.netProfitPesewas ?? 0,
      numSales: day?.numSales ?? 0,
    };
  });

  const busyHours = db
    .prepare(
      `SELECT CAST(strftime('%w', created_at, 'localtime') AS INTEGER) AS weekday,
              CAST(strftime('%H', created_at, 'localtime') AS INTEGER) AS hour,
              COUNT(*) AS numSales,
              COALESCE(SUM(total_pesewas), 0) AS revenuePesewas
         FROM sales
        WHERE voided = 0
          AND created_at >= ? AND created_at < ?
        GROUP BY weekday, hour
        ORDER BY weekday, hour`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['busyHours'];

  const expenseRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS date,
              COALESCE(SUM(amount_pesewas), 0) AS expensesPesewas
         FROM petty_cash_expenses
        WHERE created_at >= ? AND created_at < ?
        GROUP BY date(created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ date: string; expensesPesewas: number }>;
  for (const row of expenseRows) {
    const d = series.get(row.date);
    if (d) d.expensesPesewas = row.expensesPesewas;
  }

  const drawingRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS date,
              COALESCE(SUM(amount_pesewas), 0) AS drawingsPesewas
         FROM owner_drawings
        WHERE created_at >= ? AND created_at < ?
        GROUP BY date(created_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ date: string; drawingsPesewas: number }>;
  for (const row of drawingRows) {
    const d = series.get(row.date);
    if (d) d.drawingsPesewas = row.drawingsPesewas;
  }

  const supplierPaymentRows = db
    .prepare(
      `SELECT date(paid_at, 'localtime') AS date,
              COALESCE(SUM(amount_pesewas), 0) AS supplierPaymentsPesewas
         FROM supplier_payments
        WHERE paid_at >= ? AND paid_at < ?
        GROUP BY date(paid_at, 'localtime')`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ date: string; supplierPaymentsPesewas: number }>;
  for (const row of supplierPaymentRows) {
    const d = series.get(row.date);
    if (d) d.supplierPaymentsPesewas = row.supplierPaymentsPesewas;
  }

  const rows = Array.from(series.values()).sort((a, b) => a.date.localeCompare(b.date));
  const taxPaidPesewas = listTaxPaymentsForPeriod(db, {
    locationId: DEFAULT_LOCATION_ID,
    fromDate: input.fromDate,
    toDate: input.toDate,
  }).reduce((sum, payment) => sum + payment.amountPesewas, 0);
  const creditOutstandingPesewas = (db
    .prepare(
      `SELECT COALESCE(SUM(outstandingPesewas), 0) AS total
         FROM (
           SELECT s.id,
                  MAX(0, ${creditPrincipalExpr('s')} -
                    COALESCE((SELECT SUM(cpa.amount_pesewas)
                                FROM customer_payment_allocations cpa
                               WHERE cpa.sale_id = s.id), 0)
                  ) AS outstandingPesewas
             FROM sales s
            WHERE s.is_credit = 1 AND s.voided = 0
         )`,
    )
    .get() as { total: number }).total;
  const stockAtCostPesewas = (db
    .prepare(
      `WITH stock AS (
         SELECT product_id, COALESCE(SUM(quantity), 0) AS unitsOnHand
           FROM stock_movements
          WHERE location_id = ?
          GROUP BY product_id
       )
       SELECT COALESCE(SUM(stock.unitsOnHand * p.cost_price_pesewas), 0) AS total
         FROM stock
         JOIN products p ON p.id = stock.product_id
        WHERE stock.unitsOnHand > 0
          AND p.deleted_at IS NULL`,
    )
    .get(DEFAULT_LOCATION_ID) as { total: number }).total;

  const totals = rows.reduce(
    (acc, r) => ({
      revenuePesewas: acc.revenuePesewas + r.revenuePesewas,
      netProfitPesewas: acc.netProfitPesewas + r.netProfitPesewas,
      taxPayablePesewas: acc.taxPayablePesewas + r.taxPayablePesewas,
      expensesPesewas: acc.expensesPesewas + r.expensesPesewas,
      drawingsPesewas: acc.drawingsPesewas + r.drawingsPesewas,
      supplierPaymentsPesewas: acc.supplierPaymentsPesewas + r.supplierPaymentsPesewas,
      taxPaidPesewas: acc.taxPaidPesewas,
      creditOutstandingPesewas: acc.creditOutstandingPesewas,
      stockAtCostPesewas: acc.stockAtCostPesewas,
      numSales: acc.numSales + r.numSales,
    }),
    {
      revenuePesewas: 0,
      netProfitPesewas: 0,
      taxPayablePesewas: 0,
      expensesPesewas: 0,
      drawingsPesewas: 0,
      supplierPaymentsPesewas: 0,
      taxPaidPesewas,
      creditOutstandingPesewas,
      stockAtCostPesewas,
      numSales: 0,
    },
  );

  const previousTotals = previousSeries.reduce(
    (acc, d) => ({
      revenuePesewas: acc.revenuePesewas + d.revenuePesewas,
      netProfitPesewas: acc.netProfitPesewas + d.netProfitPesewas,
      numSales: acc.numSales + d.numSales,
    }),
    { revenuePesewas: 0, netProfitPesewas: 0, numSales: 0 },
  );

  // Net of returns and in canonical units, like the Margin report.
  const lineProfitSql = `
    SELECT p.id AS productId, p.sku, p.name, p.category, p.brand,
           sl.quantity * COALESCE(pu.conversion_factor, 1) AS unitsSold,
           ${lineNetRevenueSql()} AS revenuePesewas,
           ${lineNetCogsSql()} AS cogsPesewas
      FROM sale_lines sl
      JOIN sales s ON s.id = sl.sale_id
      JOIN products p ON p.id = sl.product_id
      LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
     WHERE s.voided = 0
       AND s.created_at >= ? AND s.created_at < ?
    UNION ALL
    ${returnLinesProfitSql()}`;
  const withMargin = <T extends { revenuePesewas: number; grossProfitPesewas: number }>(row: T) => ({
    ...row,
    marginBps: row.revenuePesewas > 0 ? Math.round((row.grossProfitPesewas * 10000) / row.revenuePesewas) : 0,
  });
  const topProductsByProfit = (db
    .prepare(
      `WITH line_profit AS (${lineProfitSql})
       SELECT productId, sku, name, category,
              SUM(unitsSold) AS unitsSold,
              SUM(revenuePesewas) AS revenuePesewas,
              SUM(revenuePesewas - cogsPesewas) AS grossProfitPesewas
         FROM line_profit
        GROUP BY productId
       HAVING SUM(revenuePesewas) > 0 OR SUM(revenuePesewas - cogsPesewas) != 0
        ORDER BY grossProfitPesewas DESC, revenuePesewas DESC
        LIMIT 10`,
    )
    .all(fromISO, toExclusiveISO, fromISO, toExclusiveISO) as Array<
      Omit<GraphsReportResult['topProductsByProfit'][number], 'marginBps'>
    >).map(withMargin);

  const categoryProfit = (db
    .prepare(
      `WITH line_profit AS (${lineProfitSql})
       SELECT category,
              SUM(revenuePesewas) AS revenuePesewas,
              SUM(revenuePesewas - cogsPesewas) AS grossProfitPesewas
         FROM line_profit
        GROUP BY category
       HAVING SUM(revenuePesewas) > 0
        ORDER BY grossProfitPesewas DESC`,
    )
    .all(fromISO, toExclusiveISO, fromISO, toExclusiveISO) as Array<
      Omit<GraphsReportResult['categoryProfit'][number], 'marginBps'>
    >).map(withMargin);

  const slowStock = db
    .prepare(
      `WITH stock AS (
         SELECT product_id, COALESCE(SUM(quantity), 0) AS unitsOnHand
           FROM stock_movements
          WHERE location_id = ?
          GROUP BY product_id
       ),
       last_sales AS (
         SELECT sl.product_id, MAX(s.created_at) AS lastSaleAt
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
          WHERE s.voided = 0
          GROUP BY sl.product_id
       )
       SELECT p.id AS productId, p.sku, p.name, p.category,
              stock.unitsOnHand,
              stock.unitsOnHand * p.cost_price_pesewas AS stockValuePesewas,
              CASE
                WHEN last_sales.lastSaleAt IS NULL THEN NULL
                ELSE CAST(julianday('now') - julianday(last_sales.lastSaleAt) AS INTEGER)
              END AS daysSinceLastSale
         FROM stock
         JOIN products p ON p.id = stock.product_id
         LEFT JOIN last_sales ON last_sales.product_id = p.id
        WHERE stock.unitsOnHand > 0
          AND p.deleted_at IS NULL
        ORDER BY
          CASE WHEN last_sales.lastSaleAt IS NULL THEN 1 ELSE 0 END DESC,
          daysSinceLastSale DESC,
          stockValuePesewas DESC
        LIMIT 10`,
    )
    .all(DEFAULT_LOCATION_ID) as GraphsReportResult['slowStock'];

  const customerValueRaw = db
    .prepare(
      `SELECT c.id AS customerId, c.display_name AS name,
              COALESCE(SUM(s.total_pesewas), 0) AS revenuePesewas,
              COUNT(*) AS numSales,
              MAX(s.created_at) AS lastPurchaseAt
         FROM sales s
         JOIN customers c ON c.id = s.customer_id
        WHERE s.voided = 0
          AND s.customer_id IS NOT NULL
          AND s.created_at >= ? AND s.created_at < ?
        GROUP BY c.id
        HAVING revenuePesewas > 0
        ORDER BY revenuePesewas DESC
        LIMIT 12`,
    )
    .all(fromISO, toExclusiveISO) as Array<{
      customerId: string; name: string; revenuePesewas: number; numSales: number; lastPurchaseAt: string;
    }>;
  const customerValue = customerValueRaw.map((row, idx) => ({
    ...row,
    avgBasketPesewas: row.numSales > 0 ? Math.round(row.revenuePesewas / row.numSales) : 0,
    abcClass: idx < Math.ceil(customerValueRaw.length * 0.2)
      ? 'A' as const
      : idx < Math.ceil(customerValueRaw.length * 0.5)
        ? 'B' as const
        : 'C' as const,
  }));

  const creditAging = db
    .prepare(
      `WITH open_credit AS (
         SELECT s.customer_id AS customerId,
                CASE
                  WHEN COALESCE(s.credit_due_date, date(s.created_at, '+' || c.credit_terms_days || ' days')) >= date('now') THEN 'Current'
                  WHEN julianday('now') - julianday(COALESCE(s.credit_due_date, date(s.created_at, '+' || c.credit_terms_days || ' days'))) <= 30 THEN '1-30 overdue'
                  WHEN julianday('now') - julianday(COALESCE(s.credit_due_date, date(s.created_at, '+' || c.credit_terms_days || ' days'))) <= 60 THEN '31-60 overdue'
                  WHEN julianday('now') - julianday(COALESCE(s.credit_due_date, date(s.created_at, '+' || c.credit_terms_days || ' days'))) <= 90 THEN '61-90 overdue'
                  ELSE '90+ overdue'
                END AS bucket,
                MAX(0, ${creditPrincipalExpr('s')} -
                  COALESCE((SELECT SUM(cpa.amount_pesewas)
                              FROM customer_payment_allocations cpa
                             WHERE cpa.sale_id = s.id), 0)
                ) AS outstandingPesewas
           FROM sales s
           JOIN customers c ON c.id = s.customer_id
          WHERE s.is_credit = 1 AND s.voided = 0
       )
       SELECT bucket,
              COALESCE(SUM(outstandingPesewas), 0) AS amountPesewas,
              COUNT(DISTINCT CASE WHEN outstandingPesewas > 0 THEN customerId END) AS customerCount
         FROM open_credit
        WHERE outstandingPesewas > 0
        GROUP BY bucket`,
    )
    .all() as GraphsReportResult['creditAging'];

  const expensesByCategory = db
    .prepare(
      `SELECT category, COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM petty_cash_expenses
        WHERE created_at >= ? AND created_at < ?
        GROUP BY category
        ORDER BY amountPesewas DESC`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['expensesByCategory'];

  const drawingsByCategory = db
    .prepare(
      `SELECT category, COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM owner_drawings
        WHERE created_at >= ? AND created_at < ?
        GROUP BY category
        ORDER BY amountPesewas DESC`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['drawingsByCategory'];

  const moneyOut = [
    { kind: 'Supplier payments', amountPesewas: totals.supplierPaymentsPesewas },
    { kind: 'Tax paid', amountPesewas: taxPaidPesewas },
    { kind: 'Expenses', amountPesewas: totals.expensesPesewas },
    { kind: 'Drawings', amountPesewas: totals.drawingsPesewas },
  ].filter((row) => row.amountPesewas > 0);

  const stockoutForecast = db
    .prepare(
      `WITH stock AS (
         SELECT product_id, COALESCE(SUM(quantity), 0) AS unitsOnHand
           FROM stock_movements
          WHERE location_id = ?
          GROUP BY product_id
       ),
       sales_window AS (
         -- Canonical units, as stock is kept: a crate of 24 is 24 sold.
         SELECT sl.product_id, COALESCE(SUM(sl.quantity * COALESCE(pu.conversion_factor, 1)), 0) AS unitsSold
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
          GROUP BY sl.product_id
       )
       SELECT p.id AS productId, p.sku, p.name, p.category,
              COALESCE(stock.unitsOnHand, 0) AS unitsOnHand,
              COALESCE(sales_window.unitsSold, 0) AS unitsSold,
              ROUND(COALESCE(sales_window.unitsSold, 0) * 1.0 / ?, 2) AS avgDailyUnitsSold,
              CASE
                WHEN COALESCE(sales_window.unitsSold, 0) > 0
                  THEN ROUND(COALESCE(stock.unitsOnHand, 0) * ? * 1.0 / sales_window.unitsSold, 1)
                ELSE NULL
              END AS daysCover,
              p.reorder_threshold AS reorderThreshold,
              COALESCE(stock.unitsOnHand, 0) * p.cost_price_pesewas AS stockValuePesewas
         FROM products p
         LEFT JOIN stock ON stock.product_id = p.id
         LEFT JOIN sales_window ON sales_window.product_id = p.id
        WHERE p.active = 1
          AND p.deleted_at IS NULL
          AND (COALESCE(stock.unitsOnHand, 0) > 0 OR COALESCE(sales_window.unitsSold, 0) > 0)
        ORDER BY
          CASE WHEN COALESCE(sales_window.unitsSold, 0) > 0 THEN 0 ELSE 1 END ASC,
          CASE WHEN COALESCE(sales_window.unitsSold, 0) > 0
               THEN COALESCE(stock.unitsOnHand, 0) * ? * 1.0 / sales_window.unitsSold
               ELSE 999999 END ASC,
          sales_window.unitsSold DESC
        LIMIT 12`,
    )
    .all(DEFAULT_LOCATION_ID, fromISO, toExclusiveISO, days, days, days) as GraphsReportResult['stockoutForecast'];

  const cashVarianceByWorker = db
    .prepare(
      `SELECT w.id AS workerId, w.full_name AS workerName,
              COUNT(*) AS closedShifts,
              COALESCE(SUM(s.cash_variance_pesewas), 0) AS netVariancePesewas,
              COALESCE(SUM(ABS(s.cash_variance_pesewas)), 0) AS totalAbsoluteVariancePesewas,
              ROUND(COALESCE(AVG(ABS(s.cash_variance_pesewas)), 0)) AS avgAbsoluteVariancePesewas,
              COALESCE(MIN(s.cash_variance_pesewas), 0) AS worstShortPesewas,
              COALESCE(MAX(s.cash_variance_pesewas), 0) AS worstOverPesewas
         FROM shifts s
         JOIN workers w ON w.id = s.worker_id
        WHERE s.closed_at IS NOT NULL
          AND s.cash_variance_pesewas IS NOT NULL
          AND s.closed_uncounted = 0 -- closed by itself: nobody counted
          AND s.closed_at >= ? AND s.closed_at < ?
        GROUP BY w.id
        ORDER BY totalAbsoluteVariancePesewas DESC, closedShifts DESC
        LIMIT 10`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['cashVarianceByWorker'];

  const deliveryByDay = db
    .prepare(
      `SELECT date(COALESCE(delivered_at, delivery_failed_at, updated_at), 'localtime') AS date,
              SUM(CASE WHEN delivery_status = 'DELIVERED' THEN 1 ELSE 0 END) AS deliveredCount,
              SUM(CASE WHEN delivery_status = 'FAILED' THEN 1 ELSE 0 END) AS failedCount,
              COALESCE(SUM(delivery_fee_pesewas), 0) AS deliveryFeePesewas,
              COALESCE(SUM(delivery_cost_pesewas), 0) AS deliveryCostPesewas,
              COALESCE(SUM(COALESCE(delivery_profit_pesewas, delivery_fee_pesewas - delivery_cost_pesewas)), 0) AS deliveryProfitPesewas
         FROM pending_orders
        WHERE delivery_status IN ('DELIVERED', 'FAILED')
          AND COALESCE(delivered_at, delivery_failed_at, updated_at) >= ?
          AND COALESCE(delivered_at, delivery_failed_at, updated_at) < ?
        GROUP BY date(COALESCE(delivered_at, delivery_failed_at, updated_at), 'localtime')
        ORDER BY date ASC`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['deliveryByDay'];

  const deliveryByDriver = db
    .prepare(
      `SELECT COALESCE(w.id, 'unassigned') AS driverId,
              COALESCE(w.full_name, 'Unassigned') AS driverName,
              SUM(CASE WHEN po.delivery_status = 'DELIVERED' THEN 1 ELSE 0 END) AS deliveredCount,
              SUM(CASE WHEN po.delivery_status = 'FAILED' THEN 1 ELSE 0 END) AS failedCount,
              COALESCE(SUM(po.delivery_fee_pesewas), 0) AS deliveryFeePesewas,
              COALESCE(SUM(po.delivery_cost_pesewas), 0) AS deliveryCostPesewas,
              COALESCE(SUM(COALESCE(po.delivery_profit_pesewas, po.delivery_fee_pesewas - po.delivery_cost_pesewas)), 0) AS deliveryProfitPesewas
         FROM pending_orders po
         LEFT JOIN workers w ON w.id = po.driver_id
        WHERE po.delivery_status IN ('DELIVERED', 'FAILED')
          AND COALESCE(po.delivered_at, po.delivery_failed_at, po.updated_at) >= ?
          AND COALESCE(po.delivered_at, po.delivery_failed_at, po.updated_at) < ?
        GROUP BY COALESCE(w.id, 'unassigned')
        ORDER BY deliveryProfitPesewas DESC, deliveredCount DESC
        LIMIT 10`,
    )
    .all(fromISO, toExclusiveISO) as GraphsReportResult['deliveryByDriver'];

  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    totals,
    series: rows,
    previous: {
      ...previousRange,
      ...previousTotals,
      revenueChangePct: pctChange(totals.revenuePesewas, previousTotals.revenuePesewas),
      netProfitChangePct: pctChange(totals.netProfitPesewas, previousTotals.netProfitPesewas),
      numSalesChangePct: pctChange(totals.numSales, previousTotals.numSales),
      series: previousSeries.map(({ date, revenuePesewas, netProfitPesewas }) => ({ date, revenuePesewas, netProfitPesewas })),
    },
    busyHours,
    topProductsByProfit,
    categoryProfit,
    slowStock,
    customerValue,
    creditAging,
    expensesByCategory,
    drawingsByCategory,
    moneyOut,
    stockoutForecast,
    cashVarianceByWorker,
    deliveryByDay,
    deliveryByDriver,
  };
}

export function getSalesReport(db: DB, input: SalesReportInput): SalesReportResult {
  requireReportsActor(db, input.actorWorkerId);
  const { fromISO, toExclusiveISO } = dateRangeToISO(input.fromDate, input.toDate);

  const bucketFor = (column: string) =>
    input.groupBy === 'month' ? `strftime('%Y-%m', ${column}, 'localtime')`
    : input.groupBy === 'week' ? `strftime('%Y-W%W', ${column}, 'localtime')`
    : `date(${column}, 'localtime')`;
  const bucketExpr = bucketFor('s.created_at');

  const bucketRows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COALESCE(SUM(s.total_pesewas), 0) AS revenuePesewas,
              COUNT(*) AS numSales,
              COUNT(DISTINCT s.customer_id) AS numUniqueCustomers,
              COALESCE(SUM(CASE WHEN s.channel = 'WALK_IN' THEN s.total_pesewas ELSE 0 END), 0) AS walkInPesewas,
              COALESCE(SUM(CASE WHEN s.channel = 'WHOLESALE' THEN s.total_pesewas ELSE 0 END), 0) AS wholesalePesewas,
              COALESCE(SUM(CASE WHEN s.channel = 'ROUTE' THEN s.total_pesewas ELSE 0 END), 0) AS routePesewas
         FROM sales s
         WHERE s.voided = 0
           AND s.created_at >= ? AND s.created_at < ?
         GROUP BY bucket
         ORDER BY bucket ASC`,
    )
    .all(fromISO, toExclusiveISO) as Array<Omit<SalesReportBucket, 'avgBasketPesewas' | 'returnsPesewas'>>;

  // Returns land in the period they were made. A basket is what was bought,
  // so its average stays on sales before returns.
  const returnsByBucket = new Map(
    (db.prepare(
      `SELECT ${bucketFor('cr.created_at')} AS bucket, SUM(cr.total_refund_pesewas) AS returnsPesewas
         FROM customer_returns cr
        WHERE cr.created_at >= ? AND cr.created_at < ?
        GROUP BY bucket`,
    ).all(fromISO, toExclusiveISO) as Array<{ bucket: string; returnsPesewas: number }>)
      .map((r) => [r.bucket, r.returnsPesewas]),
  );
  const buckets: SalesReportBucket[] = bucketRows.map((b) => {
    const returnsPesewas = returnsByBucket.get(b.bucket) ?? 0;
    return {
      ...b,
      revenuePesewas: b.revenuePesewas - returnsPesewas,
      returnsPesewas,
      avgBasketPesewas: b.numSales > 0 ? Math.round(b.revenuePesewas / b.numSales) : null,
    };
  });

  const byChannel = db
    .prepare(
      `SELECT s.channel AS channel,
              COALESCE(SUM(s.total_pesewas), 0) AS revenuePesewas,
              COUNT(*) AS numSales
         FROM sales s
         WHERE s.voided = 0 AND s.created_at >= ? AND s.created_at < ?
         GROUP BY s.channel
         ORDER BY revenuePesewas DESC`,
    )
    .all(fromISO, toExclusiveISO) as SalesByChannel[];

  // Read tender-by-tender from sale_payments instead of bucketing the
  // whole sale by its "primary" (largest) tender. Without this, a sale
  // paid 70 cash + 30 MoMo would attribute 100 cedis to CASH and 0 to
  // MoMo — masking real MoMo throughput. SUM(amount_pesewas) gives the
  // honest revenue per method; COUNT(DISTINCT sale_id) keeps numSales
  // meaning "sales that touched this method" so the UI's "5 sales"
  // label stays accurate (vs. counting tenders, which would double-
  // count split-payment sales).
  const byPaymentMethod = db
    .prepare(
      `SELECT sp.payment_method AS method,
              COALESCE(SUM(sp.amount_pesewas), 0) AS revenuePesewas,
              COUNT(DISTINCT sp.sale_id) AS numSales
         FROM sale_payments sp
         JOIN sales s ON s.id = sp.sale_id
         WHERE s.voided = 0 AND s.created_at >= ? AND s.created_at < ?
         GROUP BY sp.payment_method
         ORDER BY revenuePesewas DESC`,
    )
    .all(fromISO, toExclusiveISO) as SalesByPaymentMethod[];

  // By cashier: include voided counts so the owner can spot suspicious cashiers.
  const byCashier = db
    .prepare(
      `SELECT w.id AS workerId, w.full_name AS workerName,
              COALESCE(SUM(CASE WHEN s.voided = 0 THEN s.total_pesewas ELSE 0 END), 0) AS revenuePesewas,
              SUM(CASE WHEN s.voided = 0 THEN 1 ELSE 0 END) AS numSales,
              SUM(CASE WHEN s.voided = 1 THEN 1 ELSE 0 END) AS voidedCount
         FROM sales s
         JOIN workers w ON w.id = s.worker_id
         WHERE s.created_at >= ? AND s.created_at < ?
         GROUP BY w.id
         HAVING numSales > 0 OR voidedCount > 0
         ORDER BY revenuePesewas DESC`,
    )
    .all(fromISO, toExclusiveISO) as SalesByCashier[];

  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(total_pesewas), 0) AS rev,
              COUNT(*) AS n,
              COUNT(DISTINCT customer_id) AS uniq
         FROM sales
         WHERE voided = 0 AND created_at >= ? AND created_at < ?`,
    )
    .get(fromISO, toExclusiveISO) as { rev: number; n: number; uniq: number };

  const returns = returnsBetween(db, fromISO, toExclusiveISO);
  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    groupBy: input.groupBy,
    totalRevenuePesewas: totals.rev - returns.refundPesewas,
    totalGrossSalesPesewas: totals.rev,
    totalReturnsPesewas: returns.refundPesewas,
    totalNumReturns: returns.count,
    totalNumSales: totals.n,
    totalUniqueCustomers: totals.uniq,
    totalAvgBasketPesewas: totals.n > 0 ? Math.round(totals.rev / totals.n) : null,
    buckets,
    byChannel,
    byPaymentMethod,
    byCashier,
  };
}

// --- Margin report -------------------------------------------------------

export interface MarginReportInput {
  actorWorkerId: string;
  fromDate: string;
  toDate: string;
}

export interface MarginPerProduct {
  productId: string; sku: string; name: string; category: string; brand: string | null;
  unitsSold: number;
  revenuePesewas: number;
  cogsPesewas: number;
  marginPesewas: number;
  marginBps: number;  // basis points
}

export interface MarginPerCategory {
  category: string;
  unitsSold: number;
  revenuePesewas: number;
  cogsPesewas: number;
  marginPesewas: number;
  marginBps: number;
  productCount: number;
}

export interface MarginReportResult {
  fromDate: string;
  toDate: string;
  totalRevenuePesewas: number;
  totalCogsPesewas: number;
  totalMarginPesewas: number;
  totalMarginBps: number;
  byProduct: MarginPerProduct[];
  byCategory: MarginPerCategory[];
  /** Lines sold at negative margin (below cost). Each row is a single line. */
  belowCost: {
    numLines: number;
    totalLossPesewas: number;   // positive number = how much margin we lost
    worst: Array<{
      saleId: string;
      saleAt: string;
      productId: string; sku: string; name: string;
      quantity: number;
      unitPricePesewas: number;
      unitCostPesewas: number;
      marginPesewas: number;     // negative
      workerName: string;
    }>;
  };
}

export function getMarginReport(db: DB, input: MarginReportInput): MarginReportResult {
  requireReportsActor(db, input.actorWorkerId);
  const { fromISO, toExclusiveISO } = dateRangeToISO(input.fromDate, input.toDate);
  const netRevenue = lineNetRevenueSql();
  const netCogs = lineNetCogsSql();

  // unitsSold in canonical units (quantity × applied-unit factor) so mixed
  // crate/bottle sales aggregate honestly. Money columns are per-line
  // snapshots and need no conversion.
  const byProductRows = db
    .prepare(
      `WITH line_profit AS (
         SELECT p.id AS productId, p.sku, p.name, p.category, p.brand,
                sl.quantity * COALESCE(pu.conversion_factor, 1) AS unitsSold,
                ${netRevenue} AS revenuePesewas,
                ${netCogs} AS cogsPesewas
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN products p ON p.id = sl.product_id
           LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
         UNION ALL
         ${returnLinesProfitSql()}
       )
       SELECT productId, sku, name, category, brand,
              SUM(unitsSold) AS unitsSold,
              SUM(revenuePesewas) AS revenuePesewas,
              SUM(cogsPesewas) AS cogsPesewas,
              SUM(revenuePesewas - cogsPesewas) AS marginPesewas
         FROM line_profit
        GROUP BY productId
        ORDER BY marginPesewas DESC`,
    )
    .all(fromISO, toExclusiveISO, fromISO, toExclusiveISO) as Array<Omit<MarginPerProduct, 'marginBps'>>;

  const byProduct: MarginPerProduct[] = byProductRows.map((r) => ({
    ...r,
    marginBps: r.revenuePesewas > 0 ? Math.round((r.marginPesewas / r.revenuePesewas) * 10000) : 0,
  }));

  const byCategoryRows = db
    .prepare(
      `WITH line_profit AS (
         SELECT p.id AS productId, p.category AS category,
                sl.quantity * COALESCE(pu.conversion_factor, 1) AS unitsSold,
                ${netRevenue} AS revenuePesewas,
                ${netCogs} AS cogsPesewas
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN products p ON p.id = sl.product_id
           LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
         UNION ALL
         SELECT productId, category, unitsSold, revenuePesewas, cogsPesewas
           FROM (${returnLinesProfitSql()})
       )
       SELECT category,
              SUM(unitsSold) AS unitsSold,
              SUM(revenuePesewas) AS revenuePesewas,
              SUM(cogsPesewas) AS cogsPesewas,
              SUM(revenuePesewas - cogsPesewas) AS marginPesewas,
              COUNT(DISTINCT productId) AS productCount
         FROM line_profit
        GROUP BY category
        ORDER BY marginPesewas DESC`,
    )
    .all(fromISO, toExclusiveISO, fromISO, toExclusiveISO) as Array<Omit<MarginPerCategory, 'marginBps'>>;

  const byCategory: MarginPerCategory[] = byCategoryRows.map((r) => ({
    ...r,
    marginBps: r.revenuePesewas > 0 ? Math.round((r.marginPesewas / r.revenuePesewas) * 10000) : 0,
  }));

  const belowCostSummary = db
    .prepare(
      `WITH line_profit AS (
         SELECT ${netRevenue} - ${netCogs} AS marginPesewas
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
       )
       SELECT COUNT(*) AS numLines,
              COALESCE(SUM(-marginPesewas), 0) AS totalLossPesewas
         FROM line_profit
        WHERE marginPesewas < 0`,
    )
    .get(fromISO, toExclusiveISO) as { numLines: number; totalLossPesewas: number };

  const belowCostWorst = db
    .prepare(
      `WITH line_profit AS (
         SELECT s.id AS saleId, s.created_at AS saleAt,
                p.id AS productId, p.sku, p.name,
                sl.quantity,
                ${taxableSql('sl.unit_price_pesewas')} AS unitPricePesewas,
                ${taxableSql('sl.unit_cost_pesewas')} AS unitCostPesewas,
                ${netRevenue} - ${netCogs} AS marginPesewas,
                w.full_name AS workerName
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN products p ON p.id = sl.product_id
           JOIN workers w ON w.id = s.worker_id
          WHERE s.voided = 0
            AND s.created_at >= ? AND s.created_at < ?
       )
       SELECT *
         FROM line_profit
        WHERE marginPesewas < 0
        ORDER BY marginPesewas ASC
        LIMIT 10`,
    )
    .all(fromISO, toExclusiveISO) as MarginReportResult['belowCost']['worst'];

  const totals = byProduct.reduce(
    (acc, r) => ({
      rev: acc.rev + r.revenuePesewas,
      cogs: acc.cogs + r.cogsPesewas,
      margin: acc.margin + r.marginPesewas,
    }),
    { rev: 0, cogs: 0, margin: 0 },
  );

  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    totalRevenuePesewas: totals.rev,
    totalCogsPesewas: totals.cogs,
    totalMarginPesewas: totals.margin,
    totalMarginBps: totals.rev > 0 ? Math.round((totals.margin / totals.rev) * 10000) : 0,
    byProduct,
    byCategory,
    belowCost: {
      numLines: belowCostSummary.numLines,
      totalLossPesewas: belowCostSummary.totalLossPesewas,
      worst: belowCostWorst,
    },
  };
}

// --- Inventory report ----------------------------------------------------

export interface InventoryReportInput {
  actorWorkerId: string;
  locationId?: string;
  /** Window for the "units sold" rate that drives days-of-supply. Default 30. */
  velocityWindowDays?: number;
}

export interface InventoryRow {
  productId: string; sku: string; name: string;
  category: string; brand: string | null;
  unitsOnHand: number;
  costPerUnitPesewas: number;
  retailPerUnitPesewas: number;
  totalAtCostPesewas: number;
  totalAtRetailPesewas: number;
  reorderThreshold: number;
  belowReorder: boolean;
  stockout: boolean;
  unitsSoldInWindow: number;       // canonical units sold in the velocity window
  /** unitsOnHand / (unitsSoldInWindow / windowDays), both canonical. NULL if no sales in window. */
  daysOfSupply: number | null;
  lastReceivedAt: string | null;
  lastSoldAt: string | null;
}

export interface InventoryReportResult {
  generatedAt: string;
  locationId: string;
  velocityWindowDays: number;
  totalAtCostPesewas: number;
  totalAtRetailPesewas: number;
  activeSkuCount: number;
  stockoutCount: number;
  belowReorderCount: number;
  rows: InventoryRow[];
}

export function getInventoryReport(db: DB, input: InventoryReportInput): InventoryReportResult {
  requireReportsActor(db, input.actorWorkerId);
  const locationId = input.locationId ?? DEFAULT_LOCATION_ID;
  const windowDays = Math.max(1, Math.min(365, input.velocityWindowDays ?? 30));
  const windowStart = new Date();
  windowStart.setDate(windowStart.getDate() - windowDays);

  const rows = db
    .prepare(
      `SELECT p.id AS productId, p.sku, p.name, p.category, p.brand,
              p.cost_price_pesewas AS costPerUnitPesewas,
              p.walk_in_price_pesewas AS retailPerUnitPesewas,
              p.reorder_threshold AS reorderThreshold,
              COALESCE(SUM(sm.quantity), 0) AS unitsOnHand,
              (SELECT MAX(created_at) FROM stock_movements
                 WHERE product_id = p.id AND location_id = ?
                   AND reason_code IN ('RECEIVED_FROM_SUPPLIER','OPENING_STOCK'))
                AS lastReceivedAt,
              (SELECT MAX(s.created_at) FROM sale_lines sl
                 JOIN sales s ON s.id = sl.sale_id
                 WHERE sl.product_id = p.id AND s.voided = 0)
                AS lastSoldAt,
              (SELECT COALESCE(SUM(sl.quantity * COALESCE(pu.conversion_factor, 1)), 0)
                 FROM sale_lines sl
                 JOIN sales s ON s.id = sl.sale_id
                 LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
                 WHERE sl.product_id = p.id AND s.voided = 0
                   AND s.created_at >= ?)
                AS unitsSoldInWindow
         FROM products p
         LEFT JOIN stock_movements sm
           ON sm.product_id = p.id AND sm.location_id = ?
         WHERE p.deleted_at IS NULL AND p.active = 1
         GROUP BY p.id
         ORDER BY p.name ASC`,
    )
    .all(locationId, windowStart.toISOString(), locationId) as Array<
      Omit<InventoryRow, 'totalAtCostPesewas' | 'totalAtRetailPesewas' | 'belowReorder' | 'stockout' | 'daysOfSupply'>
    >;

  let totalAtCost = 0, totalAtRetail = 0;
  let stockoutCount = 0, belowReorderCount = 0;
  const enriched: InventoryRow[] = rows.map((r) => {
    const stockout = r.unitsOnHand <= 0;
    const belowReorder = !stockout && r.reorderThreshold > 0 && r.unitsOnHand <= r.reorderThreshold;
    if (stockout) stockoutCount++;
    if (belowReorder) belowReorderCount++;
    const costPerUnitPesewas = taxableFromInclusive(r.costPerUnitPesewas);
    const retailPerUnitPesewas = taxableFromInclusive(r.retailPerUnitPesewas);
    const atCost = Math.max(0, r.unitsOnHand) * costPerUnitPesewas;
    const atRetail = Math.max(0, r.unitsOnHand) * retailPerUnitPesewas;
    totalAtCost += atCost;
    totalAtRetail += atRetail;
    const daysOfSupply = r.unitsSoldInWindow > 0 && r.unitsOnHand > 0
      ? Math.round((r.unitsOnHand / (r.unitsSoldInWindow / windowDays)) * 10) / 10
      : null;
    return {
      ...r,
      costPerUnitPesewas,
      retailPerUnitPesewas,
      totalAtCostPesewas: atCost,
      totalAtRetailPesewas: atRetail,
      belowReorder,
      stockout,
      daysOfSupply,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    locationId,
    velocityWindowDays: windowDays,
    totalAtCostPesewas: totalAtCost,
    totalAtRetailPesewas: totalAtRetail,
    activeSkuCount: enriched.length,
    stockoutCount,
    belowReorderCount,
    rows: enriched,
  };
}

// --- Financial statements ------------------------------------------------

export interface FinancialStatementAccessInput {
  actorWorkerId: string;
  deviceId: string;
}

export interface BalanceSheetReportInput extends FinancialStatementAccessInput {
  asOfDate: string;
  locationId?: string;
}

export interface FinancialStatementLine {
  label: string;
  amountPesewas: number;
  note?: string | null;
}

export interface BalanceSheetReportResult {
  generatedAt: string;
  asOfDate: string;
  locationId: string;
  assets: {
    totalPesewas: number;
    inventoryAtCostPesewas: number;
    customerReceivablesPesewas: number;
    openTillCashPesewas: number;
    taxCreditPesewas: number;
    lines: FinancialStatementLine[];
  };
  liabilities: {
    totalPesewas: number;
    supplierPayablesPesewas: number;
    taxPayablePesewas: number;
    customerCreditsPesewas: number;
    lines: FinancialStatementLine[];
  };
  equity: {
    totalPesewas: number;
    lines: FinancialStatementLine[];
  };
  caveats: string[];
}

export interface CashflowReportInput extends FinancialStatementAccessInput {
  fromDate: string;
  toDate: string;
  locationId?: string;
}

export interface CashflowReportResult {
  generatedAt: string;
  fromDate: string;
  toDate: string;
  locationId: string;
  inflows: {
    totalPesewas: number;
    lines: FinancialStatementLine[];
  };
  outflows: {
    totalPesewas: number;
    lines: FinancialStatementLine[];
  };
  netCashflowPesewas: number;
  transfers: {
    totalPesewas: number;
    lines: FinancialStatementLine[];
  };
  nonCash: {
    totalPesewas: number;
    lines: FinancialStatementLine[];
  };
  caveats: string[];
}

function requireFinancialStatementAccess(
  db: DB,
  input: FinancialStatementAccessInput,
  statementType: 'BALANCE_SHEET' | 'CASHFLOW',
  period: Record<string, string>,
): void {
  requireReportsActor(db, input.actorWorkerId);
  const actor = db.prepare(
    'SELECT role FROM workers WHERE id = ?',
  ).get(input.actorWorkerId) as { role: string };
  if (actor.role !== 'OWNER' && actor.role !== 'FOUNDER') {
    throw new Error('Financial statements require OWNER or FOUNDER.');
  }
  logAudit(db, {
    workerId: input.actorWorkerId,
    action: 'FINANCIAL_STATEMENT_VIEWED',
    entityType: 'reports',
    entityId: statementType.toLowerCase(),
    afterValue: { statementType, ...period },
    deviceId: input.deviceId,
  });
}

function positiveOnly(n: number): number {
  return n > 0 ? n : 0;
}

function paymentMethodLabel(method: string): string {
  if (method === 'CASH') return 'Cash';
  if (method === 'BANK_TRANSFER') return 'Bank transfer';
  if (method.startsWith('MOMO_')) return `MoMo ${method.slice(5).replace(/_/g, ' ')}`;
  return method.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function paymentMethodRank(method: string): number {
  if (method === 'CASH') return 1;
  if (method.startsWith('MOMO_')) return 2;
  if (method === 'BANK_TRANSFER') return 3;
  return 9;
}

function datedRangeWhere(column: string): string {
  return `${column} >= ? AND ${column} < ?`;
}

function sumLines(lines: FinancialStatementLine[]): number {
  return lines.reduce((sum, line) => sum + line.amountPesewas, 0);
}

function getOpenTillCashAsOf(db: DB, locationId: string, toExclusiveISO: string): number {
  const openShifts = db
    .prepare(
      `SELECT id, opening_cash_pesewas AS openingCashPesewas
         FROM shifts
        WHERE location_id = ?
          AND opened_at < ?
          AND (closed_at IS NULL OR closed_at >= ?)`,
    )
    .all(locationId, toExclusiveISO, toExclusiveISO) as Array<{ id: string; openingCashPesewas: number }>;

  let total = 0;
  for (const shift of openShifts) {
    const cashSales = cashFromSales(db, shift.id, toExclusiveISO)
      - cashRefunded(db, shift.id, toExclusiveISO);
    const debtPaymentsCash = (db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
           FROM customer_payments
          WHERE shift_id = ?
            AND payment_method = 'CASH'
            AND received_at < ?`,
      )
      .get(shift.id, toExclusiveISO) as { total: number }).total;
    const drops = (db
      .prepare(
        `SELECT COALESCE(SUM(counted_pesewas), 0) AS total
           FROM cash_counts
          WHERE shift_id = ?
            AND count_type = 'CASH_DROP'
            AND created_at < ?`,
      )
      .get(shift.id, toExclusiveISO) as { total: number }).total;
    const expenses = (db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
           FROM petty_cash_expenses
          WHERE shift_id = ?
            AND created_at < ?`,
      )
      .get(shift.id, toExclusiveISO) as { total: number }).total;
    const taxPaymentsCash = (db
      .prepare(
        `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
           FROM tax_payments
          WHERE shift_id = ?
            AND payment_method = 'CASH'
            AND paid_at < ?`,
      )
      .get(shift.id, toExclusiveISO) as { total: number }).total;
    total += shift.openingCashPesewas + cashSales + debtPaymentsCash - drops - expenses - taxPaymentsCash
      + cashMovedNet(db, shift.id, toExclusiveISO);
  }
  return total;
}

/**
 * Tax collected and not yet paid before `toExclusiveISO`; negative is a credit.
 * Always 0 in the no-VAT build, whatever other tax payments were recorded.
 */
export function getTaxBalanceAsOf(db: DB, locationId: string, toExclusiveISO: string): number {
  if (!VAT_ENABLED) return 0;
  const output = db
    .prepare(
      `SELECT COALESCE(SUM(vat_pesewas + nhil_pesewas + getfund_pesewas), 0) AS total
         FROM sales
        WHERE location_id = ?
          AND voided = 0
          AND created_at < ?`,
    )
    .get(locationId, toExclusiveISO) as { total: number };
  const soldGoods = db
    .prepare(
      `SELECT COALESCE(SUM(${LINE_COST_SQL}), 0) AS total,
              COALESCE(SUM(${lineNetCogsSql()}), 0) AS taxable
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
        WHERE s.location_id = ?
          AND s.voided = 0
          AND s.created_at < ?`,
    )
    .get(locationId, toExclusiveISO) as { total: number; taxable: number };
  const inputTax = soldGoodsInputTax(soldGoods.total, soldGoods.taxable);
  const paid = db
    .prepare(
      `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
         FROM tax_payments
        WHERE location_id = ?
          AND paid_at < ?`,
    )
    .get(locationId, toExclusiveISO) as { total: number };
  return output.total - (inputTax.vatPesewas + inputTax.nhilPesewas + inputTax.getfundPesewas) - paid.total;
}

export function getBalanceSheetReport(db: DB, input: BalanceSheetReportInput): BalanceSheetReportResult {
  assertDateOnly('asOfDate', input.asOfDate);
  requireFinancialStatementAccess(db, input, 'BALANCE_SHEET', { asOfDate: input.asOfDate });

  const locationId = input.locationId ?? DEFAULT_LOCATION_ID;
  const { toExclusiveISO } = dateRangeToISO(input.asOfDate, input.asOfDate);

  const inventoryRows = db
    .prepare(
      `SELECT p.id, p.sku, p.name,
              p.cost_price_pesewas AS costEach,
              COALESCE(SUM(sm.quantity), 0) AS unitsOnHand
         FROM products p
         LEFT JOIN stock_movements sm
           ON sm.product_id = p.id
          AND sm.location_id = ?
          AND sm.created_at < ?
        WHERE p.deleted_at IS NULL
          AND p.active = 1
        GROUP BY p.id
       HAVING unitsOnHand > 0
        ORDER BY unitsOnHand * p.cost_price_pesewas DESC`,
    )
    .all(locationId, toExclusiveISO) as Array<{
      id: string; sku: string; name: string; costEach: number; unitsOnHand: number;
    }>;
  const inventoryAtCostPesewas = inventoryRows.reduce(
    (sum, row) => sum + row.unitsOnHand * taxableFromInclusive(row.costEach),
    0,
  );

  const receivableRows = db
    .prepare(
      `WITH open_credit AS (
         SELECT s.id AS saleId,
                c.display_name AS customerName,
                ${creditPrincipalExpr('s')} -
                  COALESCE((SELECT SUM(cpa.amount_pesewas)
                              FROM customer_payment_allocations cpa
                             WHERE cpa.sale_id = s.id
                               AND cpa.created_at < ?), 0) AS outstandingPesewas
           FROM sales s
           JOIN customers c ON c.id = s.customer_id
          WHERE s.is_credit = 1
            AND s.voided = 0
            AND s.location_id = ?
            AND s.created_at < ?
       )
       SELECT customerName AS label,
              COALESCE(SUM(outstandingPesewas), 0) AS amountPesewas
         FROM open_credit
        WHERE outstandingPesewas > 0
        GROUP BY customerName
        ORDER BY amountPesewas DESC`,
    )
    .all(toExclusiveISO, locationId, toExclusiveISO) as Array<{ label: string; amountPesewas: number }>;
  const customerReceivablesPesewas = receivableRows.reduce((sum, row) => sum + row.amountPesewas, 0);

  const openTillCashPesewas = getOpenTillCashAsOf(db, locationId, toExclusiveISO);
  const taxBalance = getTaxBalanceAsOf(db, locationId, toExclusiveISO);
  const taxCreditPesewas = taxBalance < 0 ? Math.abs(taxBalance) : 0;

  const supplierPayablesPesewas = positiveOnly((db
    .prepare(
      `SELECT COALESCE(SUM(current_balance_pesewas), 0) AS total
         FROM suppliers
        WHERE deleted_at IS NULL
          AND current_balance_pesewas > 0`,
    )
    .get() as { total: number }).total);
  const customerCreditsPesewas = Math.abs((db
    .prepare(
      `SELECT COALESCE(SUM(current_balance_pesewas), 0) AS total
         FROM customers
        WHERE deleted_at IS NULL
          AND current_balance_pesewas < 0`,
    )
    .get() as { total: number }).total);
  const taxPayablePesewas = positiveOnly(taxBalance);

  const assetLines: FinancialStatementLine[] = [
    { label: 'Inventory at cost', amountPesewas: inventoryAtCostPesewas, note: `${inventoryRows.length} stocked SKU(s)` },
    { label: 'Customer receivables', amountPesewas: customerReceivablesPesewas, note: `${receivableRows.length} customer(s) with open credit` },
    { label: 'Expected cash in open tills', amountPesewas: openTillCashPesewas, note: 'Open-shift cash only; bank and MoMo balances are not tracked by Counter.' },
  ];
  if (taxCreditPesewas > 0) {
    assetLines.push({ label: 'Tax credit', amountPesewas: taxCreditPesewas, note: 'Recorded tax payments/input credits exceed recorded tax payable.' });
  }

  const liabilityLines: FinancialStatementLine[] = [
    { label: 'Supplier payables', amountPesewas: supplierPayablesPesewas, note: 'Uses Counter supplier balance cache.' },
    { label: 'Tax payable', amountPesewas: taxPayablePesewas, note: 'Output tax less estimated input tax on sold goods and recorded tax payments.' },
    { label: 'Customer credits / prepayments', amountPesewas: customerCreditsPesewas, note: 'Negative customer balances currently recorded in Counter.' },
  ];
  const assetsTotal = sumLines(assetLines);
  const liabilitiesTotal = sumLines(liabilityLines);
  const equityTotal = assetsTotal - liabilitiesTotal;

  return {
    generatedAt: new Date().toISOString(),
    asOfDate: input.asOfDate,
    locationId,
    assets: {
      totalPesewas: assetsTotal,
      inventoryAtCostPesewas,
      customerReceivablesPesewas,
      openTillCashPesewas,
      taxCreditPesewas,
      lines: assetLines,
    },
    liabilities: {
      totalPesewas: liabilitiesTotal,
      supplierPayablesPesewas,
      taxPayablePesewas,
      customerCreditsPesewas,
      lines: liabilityLines,
    },
    equity: {
      totalPesewas: equityTotal,
      lines: [
        {
          label: 'Owner equity / retained position',
          amountPesewas: equityTotal,
          note: 'Derived as recorded assets minus recorded liabilities.',
        },
      ],
    },
    caveats: [
      'Management statement derived from Counter records, not a formal general ledger.',
      'Bank, MoMo wallet, safe cash, loans, rent deposits, and fixed assets are not tracked as balance-sheet accounts yet.',
      'Supplier payable and customer credit/prepayment lines use current Counter balance caches.',
    ],
  };
}

export function getCashflowReport(db: DB, input: CashflowReportInput): CashflowReportResult {
  requireFinancialStatementAccess(db, input, 'CASHFLOW', {
    fromDate: input.fromDate,
    toDate: input.toDate,
  });
  const locationId = input.locationId ?? DEFAULT_LOCATION_ID;
  const { fromISO, toExclusiveISO } = dateRangeToISO(input.fromDate, input.toDate);

  const salesPaidRows = db
    .prepare(
      `SELECT sp.payment_method AS method,
              COALESCE(SUM(sp.amount_pesewas), 0) AS amountPesewas
         FROM sale_payments sp
         JOIN sales s ON s.id = sp.sale_id
        WHERE s.location_id = ?
          AND s.voided = 0
          AND ${datedRangeWhere('s.created_at')}
          AND sp.payment_method != 'CREDIT'
        GROUP BY sp.payment_method`,
    )
    .all(locationId, fromISO, toExclusiveISO) as Array<{ method: string; amountPesewas: number }>;
  const customerCollectionRows = db
    .prepare(
      `SELECT payment_method AS method,
              COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM customer_payments
        WHERE ${datedRangeWhere('received_at')}
          AND payment_method != 'RETURN_CREDIT'
        GROUP BY payment_method`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ method: string; amountPesewas: number }>;

  const inflowMap = new Map<string, { kind: string; method: string; amountPesewas: number }>();
  for (const row of salesPaidRows) {
    inflowMap.set(`Sales - ${row.method}`, { kind: 'Sales', method: row.method, amountPesewas: row.amountPesewas });
  }
  for (const row of customerCollectionRows) {
    const key = `Credit collections - ${row.method}`;
    const existing = inflowMap.get(key);
    inflowMap.set(key, {
      kind: 'Credit collections',
      method: row.method,
      amountPesewas: (existing?.amountPesewas ?? 0) + row.amountPesewas,
    });
  }
  const inflowLines = Array.from(inflowMap.values())
    .sort((a, b) => paymentMethodRank(a.method) - paymentMethodRank(b.method) || b.amountPesewas - a.amountPesewas)
    .map((row) => ({
      label: `${row.kind} (${paymentMethodLabel(row.method)})`,
      amountPesewas: row.amountPesewas,
      note: null,
    }));

  const supplierPaymentRows = db
    .prepare(
      `SELECT payment_method AS method,
              COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM supplier_payments
        WHERE ${datedRangeWhere('paid_at')}
        GROUP BY payment_method`,
    )
    .all(fromISO, toExclusiveISO) as Array<{ method: string; amountPesewas: number }>;
  const expenseRows = db
    .prepare(
      `SELECT category,
              COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM petty_cash_expenses
        WHERE location_id = ?
          AND ${datedRangeWhere('created_at')}
        GROUP BY category`,
    )
    .all(locationId, fromISO, toExclusiveISO) as Array<{ category: string; amountPesewas: number }>;
  const taxPaymentRows = db
    .prepare(
      `SELECT payment_method AS method,
              COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM tax_payments
        WHERE location_id = ?
          AND ${datedRangeWhere('paid_at')}
        GROUP BY payment_method`,
    )
    .all(locationId, fromISO, toExclusiveISO) as Array<{ method: string; amountPesewas: number }>;
  const drawingRows = db
    .prepare(
      `SELECT category,
              COALESCE(SUM(amount_pesewas), 0) AS amountPesewas
         FROM owner_drawings
        WHERE location_id = ?
          AND ${datedRangeWhere('created_at')}
        GROUP BY category`,
    )
    .all(locationId, fromISO, toExclusiveISO) as Array<{ category: string; amountPesewas: number }>;

  const returnsRefunded = (db
    .prepare(
      `SELECT COALESCE(SUM(amount_pesewas), 0) AS total
         FROM cash_refunds
        WHERE location_id = ?
          AND source_type = 'CUSTOMER_RETURN'
          AND ${datedRangeWhere('created_at')}`,
    )
    .get(locationId, fromISO, toExclusiveISO) as { total: number }).total;

  const outflowLines: FinancialStatementLine[] = [
    { label: 'Cash refunds for returned goods', amountPesewas: returnsRefunded, note: null },
    ...supplierPaymentRows.map((r) => ({
      label: `Supplier payments (${paymentMethodLabel(r.method)})`,
      amountPesewas: r.amountPesewas,
      note: null,
    })),
    ...expenseRows.map((r) => ({
      label: `Expenses - ${paymentMethodLabel(r.category)}`,
      amountPesewas: r.amountPesewas,
      note: 'Petty-cash expense',
    })),
    ...taxPaymentRows.map((r) => ({
      label: `Tax paid (${paymentMethodLabel(r.method)})`,
      amountPesewas: r.amountPesewas,
      note: null,
    })),
    ...drawingRows.map((r) => ({
      label: `Owner drawings - ${paymentMethodLabel(r.category)}`,
      amountPesewas: r.amountPesewas,
      note: null,
    })),
  ].filter((r) => r.amountPesewas > 0).sort((a, b) => b.amountPesewas - a.amountPesewas);

  const transferRows = db
    .prepare(
      `SELECT COALESCE(SUM(cc.counted_pesewas), 0) AS amountPesewas,
              COUNT(*) AS count
         FROM cash_counts cc
         LEFT JOIN owner_drawings od ON od.cash_count_id = cc.id
        WHERE cc.location_id = ?
          AND cc.count_type = 'CASH_DROP'
          AND od.id IS NULL
          AND ${datedRangeWhere('cc.created_at')}`,
    )
    .get(locationId, fromISO, toExclusiveISO) as { amountPesewas: number; count: number };
  const transferLines: FinancialStatementLine[] = transferRows.amountPesewas > 0
    ? [{ label: 'Generic cash drops / transfers', amountPesewas: transferRows.amountPesewas, note: `${transferRows.count} transfer(s); not treated as business expense.` }]
    : [];

  const creditSales = (db
    .prepare(
      `SELECT COALESCE(SUM(sp.amount_pesewas), 0) AS total
         FROM sale_payments sp
         JOIN sales s ON s.id = sp.sale_id
        WHERE s.location_id = ?
          AND s.voided = 0
          AND sp.payment_method = 'CREDIT'
          AND ${datedRangeWhere('s.created_at')}`,
    )
    .get(locationId, fromISO, toExclusiveISO) as { total: number }).total;
  const supplierInvoices = (db
    .prepare(
      `SELECT COALESCE(SUM(total_pesewas), 0) AS total,
              COUNT(*) AS count
         FROM supplier_invoices
        WHERE status != 'VOID'
          AND invoice_date >= ?
          AND invoice_date <= ?`,
    )
    .get(input.fromDate, input.toDate) as { total: number; count: number });
  const nonCashLines: FinancialStatementLine[] = [];
  if (creditSales > 0) {
    nonCashLines.push({ label: 'Credit sales added to receivables', amountPesewas: creditSales, note: 'Not cash until collected.' });
  }
  if (supplierInvoices.total > 0) {
    nonCashLines.push({ label: 'Supplier invoices added to payables/inventory', amountPesewas: supplierInvoices.total, note: `${supplierInvoices.count} invoice(s); not cash until paid.` });
  }

  const inflowTotal = sumLines(inflowLines);
  const outflowTotal = sumLines(outflowLines);

  return {
    generatedAt: new Date().toISOString(),
    fromDate: input.fromDate,
    toDate: input.toDate,
    locationId,
    inflows: { totalPesewas: inflowTotal, lines: inflowLines },
    outflows: { totalPesewas: outflowTotal, lines: outflowLines },
    netCashflowPesewas: inflowTotal - outflowTotal,
    transfers: { totalPesewas: sumLines(transferLines), lines: transferLines },
    nonCash: { totalPesewas: sumLines(nonCashLines), lines: nonCashLines },
    caveats: [
      'Direct-method management cashflow from recorded Counter activity.',
      'Generic cash drops are shown as transfers because Counter does not know whether they went to a safe, bank, or owner.',
      'Bank and MoMo wallet balances are not tracked as accounts yet.',
    ],
  };
}
