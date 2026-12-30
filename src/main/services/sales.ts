// Sales service. completeSale() is the most safety-critical transaction in
// the system: sales + sale_lines + stock_movements + audit_log all written
// atomically, or none at all.
//
// This is the function that the pushback-fix #5 integration test guards.
// Don't add code paths here without a test that covers them.

import type { Database as DB } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { logAudit } from '../db/audit.js';
import { insertStockMovement, unitsOnHand } from './stockMovements.js';
import { bestTierFor } from './pricingTiers.js';
import { findBestOverride } from './customerPriceOverrides.js';
import { defaultSaleUnit, getUnit, priceForUnit } from './productUnits.js';
import { assertNotSealed } from './periods.js';
import {
  isLedgerPostingEnabled,
  postSaleIfActive,
  recordInventoryValuationMovement,
} from './ledger.js';
import { verifyPin } from './workers.js';
import {
  DISCOUNT_ABS_THRESHOLD_PESEWAS,
  DISCOUNT_PERCENT_THRESHOLD_BPS,
} from '../../shared/lib/constants.js';
import { getPrinter, type Station } from '../printer/printer.js';
import type { SaleReceipt } from '../printer/receipt.js';
import { getReceiptConfig } from './receiptConfig.js';
import { vatForSale, VAT_ENABLED } from '../../shared/lib/vat.js';
import { computeTrueBalance } from './customerCredit.js';
import { recordDirectAction } from './directActions.js';
import { formatMoneyWithCurrency } from '../../shared/lib/money.js';

export type SaleChannel = 'WALK_IN' | 'WHOLESALE' | 'ROUTE';

export interface ProductSearchResult {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string;
  /** Per-unit price for the default sale unit (smallest sellable). */
  unitPricePesewas: number;
  /** Per-canonical-unit cost (unchanged from before). */
  costPricePesewas: number;
  /** Stock on hand in canonical units. */
  unitsOnHand: number;
  isReturnable: boolean;
  /** Default sale unit info — what the cart will use when this product is added. */
  defaultUnitId: string | null;
  defaultUnitName: string;          // 'UNIT' for legacy, otherwise actual name
  defaultUnitFactor: number;         // 1 for legacy, multiplier otherwise
  /** Canonical-unit price (channel base) for tier lookups in the renderer. */
  canonicalChannelPricePesewas: number;
}

/**
 * Search products by SKU prefix or name substring (case-insensitive).
 * Returns channel-priced rows with current stock at the given location.
 */
export function searchProducts(
  db: DB,
  query: string,
  channel: SaleChannel,
  locationId: string,
  limit = 12,
): ProductSearchResult[] {
  const priceCol = channelPriceColumn(channel);

  const trimmed = query.trim();
  let sql: string;
  let params: unknown[];

  if (trimmed === '') {
    sql = `
      SELECT id, sku, barcode, name, brand, category,
             ${priceCol} AS unit_price_pesewas,
             cost_price_pesewas,
             is_returnable
        FROM products
        WHERE active = 1 AND deleted_at IS NULL
        ORDER BY name ASC
        LIMIT ?`;
    params = [limit];
  } else {
    const like = `%${trimmed}%`;
    const skuPrefix = `${trimmed}%`;
    // SKU matches substring (not prefix-only) so typing the middle of a
    // SKU still finds the product. ORDER BY keeps prefix matches on top
    // so an exact SKU prefix still surfaces first. Name + barcode kept
    // the same.
    sql = `
      SELECT id, sku, barcode, name, brand, category,
             ${priceCol} AS unit_price_pesewas,
             cost_price_pesewas,
             is_returnable
        FROM products
        WHERE active = 1 AND deleted_at IS NULL
          AND (sku LIKE ? COLLATE NOCASE OR name LIKE ? COLLATE NOCASE OR barcode = ?)
        ORDER BY
          CASE WHEN sku LIKE ? COLLATE NOCASE THEN 0 ELSE 1 END,
          name ASC
        LIMIT ?`;
    params = [like, like, trimmed, skuPrefix, limit];
  }

  const rows = db.prepare(sql).all(...params) as ProductRow[];
  return rows.map((r) => toSearchResult(db, r, channel, locationId));
}

/**
 * Quick picks for the sale screen: the products sold most at this location
 * over the last `days` days, ranked by canonical units (2 crates of 24 count
 * as 48, not 2). Returned exactly as search returns them — priced for
 * `channel` in the default sale unit — so a tap adds the same cart line a
 * search hit would. Voided sales don't count (a corrected sale's original is
 * voided too); inactive and deleted products are left out.
 */
export function topSellingProducts(
  db: DB,
  channel: SaleChannel,
  locationId: string,
  { days = 30, limit = 8, now = new Date() }: { days?: number; limit?: number; now?: Date } = {},
): ProductSearchResult[] {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db.prepare(`
    SELECT p.id, p.sku, p.barcode, p.name, p.brand, p.category,
           p.${channelPriceColumn(channel)} AS unit_price_pesewas,
           p.cost_price_pesewas,
           p.is_returnable,
           SUM(sl.quantity * COALESCE(pu.conversion_factor, 1)) AS units_sold
      FROM sale_lines sl
      JOIN sales s ON s.id = sl.sale_id
      JOIN products p ON p.id = sl.product_id
      LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
     WHERE s.voided = 0
       AND s.location_id = ?
       AND s.created_at >= ?
       AND p.active = 1 AND p.deleted_at IS NULL
     GROUP BY p.id
     ORDER BY units_sold DESC, p.name ASC
     LIMIT ?`).all(locationId, since, limit) as ProductRow[];
  return rows.map((r) => toSearchResult(db, r, channel, locationId));
}

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string;
  unit_price_pesewas: number;
  cost_price_pesewas: number;
  is_returnable: number;
}

function channelPriceColumn(channel: SaleChannel): string {
  return channel === 'WHOLESALE' ? 'wholesale_price_pesewas'
    : channel === 'ROUTE' ? 'route_price_pesewas'
    : 'walk_in_price_pesewas';
}

function toSearchResult(db: DB, r: ProductRow, channel: SaleChannel, locationId: string): ProductSearchResult {
  const def = defaultSaleUnit(db, r.id);
  // Display price for the default sale unit, scaled to the current channel.
  // Walk-in returns the unit's stored price directly; wholesale/route
  // scale proportionally to the product's channel canonical ratio.
  const displayPrice = priceForUnit(db, r.id, def?.id ?? null, channel);
  return {
    id: r.id,
    sku: r.sku,
    barcode: r.barcode,
    name: r.name,
    brand: r.brand,
    category: r.category,
    unitPricePesewas: displayPrice,
    costPricePesewas: r.cost_price_pesewas,
    unitsOnHand: unitsOnHand(db, r.id, locationId),
    isReturnable: r.is_returnable === 1,
    defaultUnitId: def ? def.id : null,
    defaultUnitName: def ? def.unitName : 'UNIT',
    defaultUnitFactor: def ? def.conversionFactor : 1,
    canonicalChannelPricePesewas: r.unit_price_pesewas,
  };
}

export interface CompleteSaleLine {
  productId: string;
  /** Quantity expressed in the chosen unit (or canonical if unitId is omitted). */
  quantity: number;
  /** Optional sellable unit id. If omitted, defaultSaleUnit() picks the smallest. */
  unitId?: string | null;
  /** Per-unit price the worker quoted to the customer. */
  unitPricePesewas: number;
  /** A supervisor, owner or founder typed this line's price: charge
   *  unitPricePesewas as it is, up or down, with no tier, customer price or
   *  catalog floor applied. Refused for anyone else. Audited, and a
   *  supervisor's goes on the owner's list. */
  priceSet?: boolean;
}

export interface SalePaymentInput {
  method: string;                       // 'CASH' | 'MOMO_*' | 'CREDIT' | 'BANK_TRANSFER'
  amountPesewas: number;                // tender amount, must be > 0
  reference?: string | null;            // MoMo ref, check #, etc
  cashGivenPesewas?: number | null;     // only when method = CASH
}

export interface CompleteSaleInput {
  /** Staff explicitly confirm goods are present but receipt entry is pending. */
  allowUnrecordedStock?: boolean;
  shiftId: string;
  workerId: string;
  workerName: string;
  locationId: string;
  channel: SaleChannel;
  lines: CompleteSaleLine[];
  discountPesewas?: number;
  discountReason?: string | null;
  /** Required when discount crosses the threshold (5% or GHS 2.00 absolute). */
  supervisorWorkerId?: string | null;
  supervisorPin?: string | null;

  // --- Payment: either a single tender (legacy) or a payments[] array (split) ---
  /** New: array of tenders. Sum of amountPesewas must equal total_pesewas. */
  payments?: SalePaymentInput[];
  /** Legacy single-tender shortcut. If `payments` is omitted, these fields
   *  build a single-row payments array. */
  paymentMethod?: string;
  paymentReference?: string | null;
  cashGivenPesewas?: number | null;

  customerId?: string | null;
  deviceId: string;
  shopName: string;
  shopSubtitle?: string | null;
  /** Print station to route this sale's receipt to. Stamped at the transport
   *  boundary (phone/HTTP -> 'door', desktop -> 'counter'). Defaults to
   *  'counter' when absent. */
  station?: Station;
  /** When true, skip tier/customer-override re-pricing and use each line's
   *  unitPricePesewas verbatim. Used by sale correction so a price change since
   *  the original sale can't silently move a re-rung "unchanged" line's total. */
  lockPrices?: boolean;
  /** When set, this sale is the corrected replacement of an original; the
   *  receipt prints a "CORRECTED — supersedes #<id>" header. The DB link is
   *  written by correctSale, not here. */
  supersedesSaleId?: string | null;
  /** Pieces of each product the sale being replaced had already taken. Those
   *  goods left the shop, so an edit that needs no more of them isn't asked
   *  about unrecorded stock again. Set by correctSale.ts only. */
  alreadyTaken?: Map<string, number>;
  /** Pay-later due date to keep (sale correction). Otherwise today + the
   *  customer's credit terms. */
  creditDueDate?: string | null;
}

/** Synchronous core of completeSale: validation + pricing + the atomic DB
 *  writes + the built receipt, with NO printing. Returned so a larger
 *  transaction (sale correction) can compose it; completeSale prints after. */
export interface CompleteSaleCoreResult {
  saleId: string;
  totalPesewas: number;
  changePesewas: number | null;
  receipt: SaleReceipt;
  station: Station;
}

export interface CompleteSaleResult {
  saleId: string;
  totalPesewas: number;
  changePesewas: number | null;
  printerFailed: boolean;
  printerError?: string;
  /** Automatic printing is off, so nothing was sent to the printer. */
  printSkipped: boolean;
  /** Where this sale's receipt was routed ('counter' or 'door'). The renderer
   *  uses it to escalate a door-printer failure into a blocking "send to
   *  counter" alert for the phone cashier. */
  station: Station;
  /** The receipt struct used by the auto-print path. Returned so the renderer
   *  can offer an on-demand reprint via the browser print dialog. */
  receipt: SaleReceipt;
}

/**
 * Synchronous core: writes sales + sale_lines + sale_payments +
 * stock_movements + audit_log in one DB transaction and builds the receipt.
 * Does NOT print. Because it's synchronous it can be composed inside a larger
 * transaction (e.g. correctSale's void + re-ring). The async completeSale
 * wrapper below calls this and then prints.
 */
export function completeSaleCore(
  db: DB,
  input: CompleteSaleInput,
): CompleteSaleCoreResult {
  // --- input validation -----------------------------------------------------
  if (input.lines.length === 0) {
    throw new Error('completeSale: cart is empty');
  }
  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error(`completeSale: line quantity must be a positive integer, got ${line.quantity}`);
    }
    if (!Number.isInteger(line.unitPricePesewas) || line.unitPricePesewas < 0) {
      throw new Error(`completeSale: line unitPricePesewas must be a non-negative integer`);
    }
  }
  if (input.lines.some((l) => l.priceSet) && !input.lockPrices) {
    const seller = db.prepare(
      'SELECT role FROM workers WHERE id = ? AND active = 1 AND deleted_at IS NULL AND terminated_at IS NULL',
    ).get(input.workerId) as { role: string } | undefined;
    if (!seller || !['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(seller.role)) {
      throw new Error('completeSale: only a supervisor, owner or founder can change a price');
    }
  }
  const discount = input.discountPesewas ?? 0;
  if (!Number.isInteger(discount) || discount < 0) {
    throw new Error(`completeSale: discountPesewas must be a non-negative integer`);
  }
  if (discount > 0 && !input.discountReason) {
    throw new Error(`completeSale: discount > 0 requires a discountReason`);
  }

  // Normalize legacy single-payment -> payments[] array. After this block,
  // `payments` is the source of truth and `input.paymentMethod` etc are
  // ignored.
  let payments: SalePaymentInput[];
  if (input.payments && input.payments.length > 0) {
    payments = input.payments;
  } else if (input.paymentMethod) {
    payments = [{
      method: input.paymentMethod,
      amountPesewas: 0, // placeholder — filled below once we know totalPesewas
      reference: input.paymentReference ?? null,
      cashGivenPesewas: input.cashGivenPesewas ?? null,
    }];
  } else {
    throw new Error('completeSale: must provide either `payments` or `paymentMethod`');
  }

  // Invariant 10: every MoMo tender must carry a reference.
  for (const p of payments) {
    if (p.method.startsWith('MOMO_')) {
      if (!p.reference || p.reference.trim() === '') {
        throw new Error(
          'MoMo payment requires a transaction reference. Ask the customer for the txn ID.',
        );
      }
    }
  }

  // CREDIT can be a tender within a split — but if any line is CREDIT we need
  // a customer. (You can pay 30 cash + 50 credit; the 50 needs a customer.)
  const hasCredit = payments.some((p) => p.method === 'CREDIT');
  if (hasCredit && !input.customerId) {
    throw new Error('completeSale: credit tender requires a customer');
  }
  // Legacy isCredit boolean used downstream for stock movement reason +
  // sales.is_credit flag. Keep meaning: "this sale has any credit tender."
  const isCredit = hasCredit;
  let creditCustomer: {
    id: string;
    blocked: number;
    current_balance_pesewas: number;
    credit_limit_pesewas: number;
    credit_terms_days: number;
    cash_only: number;
  } | null = null;
  if (input.customerId) {
    const cust = db
      .prepare(
        `SELECT id, blocked, current_balance_pesewas, credit_limit_pesewas,
                credit_terms_days, cash_only
           FROM customers WHERE id = ? AND deleted_at IS NULL`,
      )
      .get(input.customerId) as
      | {
          id: string; blocked: number; current_balance_pesewas: number;
          credit_limit_pesewas: number; credit_terms_days: number; cash_only: number;
        }
      | undefined;
    if (!cust) throw new Error(`completeSale: customer ${input.customerId} not found`);
    if (cust.blocked === 1) throw new Error(`completeSale: customer is blocked from credit`);
    creditCustomer = cust;
  }

  // --- compute totals -------------------------------------------------------
  // Snapshot cost from products at sale time.
  const productRows = new Map<
    string,
    { name: string; cost: number; isReturnable: number }
  >();
  for (const line of input.lines) {
    const p = db
      .prepare(
        `SELECT name, cost_price_pesewas, is_returnable
           FROM products WHERE id = ? AND active = 1 AND deleted_at IS NULL`,
      )
      .get(line.productId) as
      | { name: string; cost_price_pesewas: number; is_returnable: number }
      | undefined;
    if (!p) {
      // Usually switched off in Products (or removed by an import) after the
      // cashier added it — the cart line outlives the product. Name it, so the
      // till can say which line to remove instead of showing an id.
      const gone = db
        .prepare(`SELECT name, deleted_at FROM products WHERE id = ?`)
        .get(line.productId) as { name: string; deleted_at: string | null } | undefined;
      if (!gone) throw new Error(`completeSale: product ${line.productId} not found`);
      throw new Error(
        `completeSale: "${gone.name}" is no longer for sale ` +
          `(${gone.deleted_at ? 'deleted' : 'switched off'} in Products)`,
      );
    }
    productRows.set(line.productId, {
      name: p.name,
      cost: p.cost_price_pesewas,
      isReturnable: p.is_returnable,
    });
  }

  // Resolve sellable unit per line. If unitId is omitted, fall back to the
  // product's defaultSaleUnit(). Convert quantity to canonical for stock
  // movements; line totals stay in unit-priced math.
  type ResolvedLine = {
    productId: string; unitId: string; unitName: string;
    factor: number;                      // unit -> canonical
    quantityInUnit: number;
    quantityCanonical: number;
    unitPricePesewas: number;
    /** Channel list price for this unit at ring time — snapshotted on the
     *  line so underpricing stays detectable after catalog price changes. */
    listPricePesewas: number;
    canonicalUnitCostPesewas: number;    // products.cost_price_pesewas / factor (rounded down — see note)
  };
  const resolvedLines: ResolvedLine[] = [];
  const appliedTierIds: Array<string | null> = [];

  for (const l of input.lines) {
    let unit;
    if (l.unitId) {
      unit = getUnit(db, l.unitId);
      if (!unit) throw new Error(`completeSale: unit ${l.unitId} not found`);
      if (!unit.active) throw new Error(`completeSale: unit ${l.unitId} is inactive`);
      if (unit.productId !== l.productId) {
        throw new Error(`completeSale: unit ${l.unitId} does not belong to product ${l.productId}`);
      }
      if (!unit.isSaleUnit) {
        throw new Error(`completeSale: unit '${unit.unitName}' is not flagged as a sale unit`);
      }
    } else {
      unit = defaultSaleUnit(db, l.productId);
      if (!unit) {
        // No defined units yet — accept the legacy "canonical-only" path.
        // We synthesize a virtual unit on the fly: factor=1, no DB id.
        unit = null;
      }
    }
    const factor = unit ? unit.conversionFactor : 1;
    const productRow = productRows.get(l.productId)!;
    // products.cost_price_pesewas is ALREADY the per-canonical-unit cost
    // (see stockReceipts.ts, which sets it via sumValue/sumQty across
    // canonical movements). Do not divide by factor again — that bug was
    // silently floor-rounding cost to near-zero for any non-canonical sale
    // (factor=24 CASE → 483/24=20, then 20×24=480 stored as the per-case
    // cost basis, wildly inflating margin). When factor=1 the old math was
    // a no-op so all existing factor=1 tests still pass.
    const canonicalCost = productRow.cost;
    const quantityCanonical = l.quantity * factor;

    // Volume tier: lookup is canonical-quantity, channel-aware, AND
    // unit-aware. A tier with applies_to_unit_id = unit.id only matches when
    // this line is sold in that unit; tiers with applies_to_unit_id = NULL
    // apply across all units.
    const tier = bestTierFor(
      db, l.productId, input.channel, quantityCanonical,
      unit ? unit.id : null,
    );
    let unitPrice = l.unitPricePesewas;
    let appliedTierId: string | null = null;

    // Channel list price for this unit — the walk-in/wholesale/route price the
    // catalog says this unit sells at. Snapshotted on the line below.
    const listPrice = priceForUnit(db, l.productId, unit ? unit.id : null, input.channel);

    // lockPrices (sale correction): use the line's price verbatim, skipping
    // tier/override re-pricing AND the price floor, so re-ringing the original
    // lines can't shift their totals if prices changed since the original sale.
    // priceSet (a senior typed the price): also verbatim, up or down. The
    // catalog price is still snapshotted, so the change shows in reports.
    if (!input.lockPrices && !l.priceSet) {
      // The floor: the lowest price this line may be rung at without a
      // discount. Starts at the list price; a customer override or a volume
      // tier can legitimately lower it.
      let floorPrice = listPrice;

      // Wave C.2: per-customer price override beats the line's input price.
      // Override is per-display-unit (same units as l.unitPricePesewas), so
      // no factor conversion needed here. Tier may still beat the override
      // if a volume break gives a better price.
      if (input.customerId && unit) {
        const ov = findBestOverride(db, input.customerId, l.productId, unit.id, input.channel);
        if (ov) {
          floorPrice = Math.min(floorPrice, ov.pricePesewas);
          if (ov.pricePesewas < unitPrice) {
            unitPrice = ov.pricePesewas;
          }
        }
      }

      if (tier) {
        // Tier is per-canonical-unit; convert to per-unit for line math.
        const tierUnitPrice = tier.unitPricePesewas * factor;
        floorPrice = Math.min(floorPrice, tierUnitPrice);
        if (tierUnitPrice < unitPrice) {
          unitPrice = tierUnitPrice;
          appliedTierId = tier.id;
        }
      }

      // Price floor: the client's quoted price is not trusted below the best
      // legitimate price. Anything lower must go through the discount field,
      // which is supervisor-gated above a threshold and always audited.
      if (unitPrice < floorPrice) {
        const productName = productRows.get(l.productId)!.name;
        throw new Error(
          `completeSale: ${productName} is priced at ${unitPrice} pesewas, below the ` +
          `active catalog price of ${floorPrice} for this unit/channel. Ring it at the ` +
          `catalog price and record any approved reduction as a discount.`,
        );
      }
    }
    appliedTierIds.push(appliedTierId);

    resolvedLines.push({
      productId: l.productId,
      unitId: unit ? unit.id : '',          // empty = legacy canonical-only path
      unitName: unit ? unit.unitName : 'UNIT',
      factor,
      quantityInUnit: l.quantity,
      quantityCanonical,
      unitPricePesewas: unitPrice,
      listPricePesewas: listPrice,
      canonicalUnitCostPesewas: canonicalCost,
    });
  }

  const subtotalPesewas = resolvedLines.reduce(
    (sum, l) => sum + l.unitPricePesewas * l.quantityInUnit,
    0,
  );
  const totalPesewas = subtotalPesewas - discount;
  if (totalPesewas < 0) {
    throw new Error(`completeSale: discount exceeds subtotal`);
  }

  // VAT (Ghana, Act 1151). Prices are VAT-inclusive so the total is unchanged;
  // we extract the tax out of it for the record/receipt. In the no-VAT build
  // vatForSale() returns zeros (which deliberately do NOT sum to the total), so
  // the reconciliation identity is only asserted when VAT is on.
  const vat = vatForSale(totalPesewas);
  if (
    VAT_ENABLED &&
    vat.taxablePesewas + vat.vatPesewas + vat.nhilPesewas + vat.getfundPesewas !== totalPesewas
  ) {
    throw new Error('completeSale: VAT breakdown does not reconcile to the total');
  }

  // Discount supervisor gate: above either threshold, supervisor PIN required.
  // Skipped under lockPrices (sale correction): the carried-forward discount was
  // already approved on the original sale; re-gating it would block corrections.
  if (discount > 0 && !input.lockPrices) {
    const percentLimit = Math.floor((subtotalPesewas * DISCOUNT_PERCENT_THRESHOLD_BPS) / 10000);
    const limit = Math.max(percentLimit, DISCOUNT_ABS_THRESHOLD_PESEWAS);
    if (discount > limit) {
      if (!input.supervisorWorkerId || !input.supervisorPin) {
        throw new Error(
          `discount of ${discount} pesewas exceeds the ${limit}-pesewa limit and requires supervisor approval`,
        );
      }
      const sup = db
        .prepare('SELECT role, active, deleted_at, terminated_at FROM workers WHERE id = ?')
        .get(input.supervisorWorkerId) as
        | { role: string; active: number; deleted_at: string | null; terminated_at: string | null }
        | undefined;
      if (!sup || sup.active !== 1 || sup.deleted_at || sup.terminated_at) {
        throw new Error('discount supervisor not found or inactive');
      }
      if (!['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(sup.role)) {
        throw new Error(`${sup.role} cannot approve a discount; need SUPERVISOR/OWNER/FOUNDER`);
      }
      const auth = verifyPin(db, input.supervisorWorkerId, input.supervisorPin, input.deviceId);
      if (!auth.ok) {
        throw new Error(
          auth.reason === 'LOCKED_OUT'
            ? `discount supervisor locked out until ${auth.lockedUntil}`
            : `discount supervisor PIN check failed (${auth.reason})`,
        );
      }
    }
  }

  // CASH: compute change. We allow cashGiven to equal total (no change).
  let changePesewas: number | null = null;
  // For legacy single-tender callers we filled amountPesewas = 0 above.
  // Now that totalPesewas is known, set the legacy cash tender to total
  // (the cashier may have given MORE — stored on cash_given_pesewas).
  if (input.payments == null && payments.length === 1) {
    payments[0]!.amountPesewas = totalPesewas;
  }

  // Validate every tender amount + cash overpay rules.
  for (const p of payments) {
    if (!Number.isInteger(p.amountPesewas) || p.amountPesewas <= 0) {
      throw new Error(`completeSale: tender amount must be a positive integer (${p.method}: ${p.amountPesewas})`);
    }
    if (p.method === 'CASH' && p.cashGivenPesewas != null) {
      if (!Number.isInteger(p.cashGivenPesewas) || p.cashGivenPesewas < 0) {
        throw new Error(`completeSale: cashGivenPesewas must be a non-negative integer`);
      }
      if (p.cashGivenPesewas < p.amountPesewas) {
        throw new Error(`completeSale: cash given (${p.cashGivenPesewas}) less than tender (${p.amountPesewas})`);
      }
    }
  }

  const tendersTotal = payments.reduce((sum, p) => sum + p.amountPesewas, 0);
  if (tendersTotal !== totalPesewas) {
    throw new Error(
      `completeSale: tenders total ${tendersTotal} ≠ sale total ${totalPesewas}. ` +
      `Adjust amounts so payments sum exactly to the sale total.`,
    );
  }

  const creditAmount = payments
    .filter((p) => p.method === 'CREDIT')
    .reduce((sum, p) => sum + p.amountPesewas, 0);
  if (hasCredit && creditCustomer) {
    if (creditCustomer.cash_only === 1) {
      throw new Error('completeSale: customer is marked cash-only; credit sale blocked');
    }
    const currentCreditBalance = computeTrueBalance(db, creditCustomer.id);
    if (
      creditCustomer.credit_limit_pesewas > 0 &&
      currentCreditBalance + creditAmount > creditCustomer.credit_limit_pesewas
    ) {
      throw new Error(
        `completeSale: credit would exceed customer limit ` +
        `(${currentCreditBalance + creditAmount} > ${creditCustomer.credit_limit_pesewas} pesewas)`,
      );
    }
  }

  // Pick the "primary" method = largest tender. Stable tiebreaker: first occurrence.
  let primary = payments[0]!;
  for (const p of payments) if (p.amountPesewas > primary.amountPesewas) primary = p;

  // Aggregate change across all CASH tenders.
  changePesewas = payments
    .filter((p) => p.method === 'CASH' && p.cashGivenPesewas != null)
    .reduce((acc, p) => acc + ((p.cashGivenPesewas ?? p.amountPesewas) - p.amountPesewas), 0);
  if (changePesewas === 0) changePesewas = null; // null when no cash overpay

  // Map channel -> stock-movement reason code.
  const reasonCode =
    isCredit ? 'SALE_CREDIT'
    : input.channel === 'ROUTE' ? 'SALE_ROUTE'
    : 'SALE_WALK_IN';

  const saleId = `sa-${uuidv4()}`;
  const now = new Date().toISOString();
  const creditDueDate = hasCredit && creditCustomer
    ? input.creditDueDate ?? (() => {
        const d = new Date(`${now.slice(0, 10)}T00:00:00.000Z`);
        d.setUTCDate(d.getUTCDate() + Math.max(0, creditCustomer.credit_terms_days));
        return d.toISOString().slice(0, 10);
      })()
    : null;

  // Day-lock guard: refuse new sales after a sealed business day. Same
  // pattern as voids.ts and breakage.ts — sealed days must never accept
  // new mutations or the day totals stop matching the audit trail.
  const businessDate = now.slice(0, 10);
  assertNotSealed(db, input.locationId, businessDate, 'completing a sale');

  // --- atomic transaction ---------------------------------------------------
  const tx = db.transaction(() => {
    const requested = new Map<string, number>();
    for (const line of resolvedLines) requested.set(line.productId, (requested.get(line.productId) ?? 0) + line.quantityCanonical);
    const shortfalls = [...requested].flatMap(([productId, quantity]) => {
      const available = unitsOnHand(db, productId, input.locationId);
      return quantity > available ? [{ productId, requested: quantity, available, balanceAfter: available - quantity }] : [];
    });
    const unconfirmed = shortfalls.filter((s) => s.requested > (input.alreadyTaken?.get(s.productId) ?? 0));
    if (unconfirmed.length && input.allowUnrecordedStock !== true) {
      const first = unconfirmed[0]!;
      throw new Error(`${productRows.get(first.productId)!.name}: only ${Math.max(0, first.available)} smallest units recorded, ${first.requested} needed. Record restock, reduce quantity, or select “Restock not recorded yet” if the goods are here.`);
    }
    if (shortfalls.length) logAudit(db, { workerId: input.workerId, action: 'SALE_UNRECORDED_STOCK',
      entityType: 'sales', entityId: saleId, afterValue: { shortfalls }, deviceId: input.deviceId });
    db.prepare(
      `INSERT INTO sales (
        id, shift_id, worker_id, location_id, customer_id, channel,
        subtotal_pesewas, discount_pesewas, discount_reason, total_pesewas,
        taxable_pesewas, vat_pesewas, nhil_pesewas, getfund_pesewas,
        payment_method, payment_reference, is_credit, credit_due_date,
        created_by, updated_by, device_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      saleId,
      input.shiftId,
      input.workerId,
      input.locationId,
      input.customerId ?? null,
      input.channel,
      subtotalPesewas,
      discount,
      discount > 0 ? input.discountReason ?? null : null,
      totalPesewas,
      vat.taxablePesewas,
      vat.vatPesewas,
      vat.nhilPesewas,
      vat.getfundPesewas,
      primary.method,
      primary.reference ?? null,
      isCredit ? 1 : 0,
      creditDueDate,
      input.workerId,
      input.workerId,
      input.deviceId,
    );

    // Insert one row per tender in sale_payments. Source of truth for splits.
    for (let pIdx = 0; pIdx < payments.length; pIdx++) {
      const pay = payments[pIdx]!;
      const payChange = (pay.method === 'CASH' && pay.cashGivenPesewas != null)
        ? (pay.cashGivenPesewas - pay.amountPesewas)
        : null;
      db.prepare(
        `INSERT INTO sale_payments (
          id, sale_id, payment_method, amount_pesewas, reference,
          cash_given_pesewas, change_pesewas, display_order,
          created_by, updated_by, device_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `s-pay-${uuidv4()}`,
        saleId,
        pay.method,
        pay.amountPesewas,
        pay.reference ?? null,
        pay.method === 'CASH' ? (pay.cashGivenPesewas ?? null) : null,
        payChange,
        pIdx,
        input.workerId,
        input.workerId,
        input.deviceId,
      );
    }

    for (let i = 0; i < resolvedLines.length; i++) {
      const line = resolvedLines[i]!;
      const tierId = appliedTierIds[i] ?? null;
      const lineId = `sl-${uuidv4()}`;
      // Line totals are computed in the unit the worker chose; quantity on
      // sale_lines is the unit-quantity (legacy semantics for non-unit products).
      const lineTotal = line.unitPricePesewas * line.quantityInUnit;
      // Margin uses canonical cost × canonical quantity for honesty across units.
      const totalCogsForLine = line.canonicalUnitCostPesewas * line.quantityCanonical;
      const margin = lineTotal - totalCogsForLine;

      db.prepare(
        `INSERT INTO sale_lines (
          id, sale_id, product_id, quantity,
          unit_price_pesewas, unit_cost_pesewas, list_price_pesewas,
          line_total_pesewas, margin_pesewas, line_cogs_pesewas,
          applied_tier_id, applied_unit_id,
          created_by, updated_by, device_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        lineId,
        saleId,
        line.productId,
        line.quantityInUnit,
        line.unitPricePesewas,
        // sale_lines.unit_cost_pesewas snapshots cost-per-unit-sold (NOT canonical)
        // as canonicalCost * factor. Informational only: line_cogs_pesewas is the
        // cost authority and the table CHECK is margin = line_total - line_cogs (0054).
        line.canonicalUnitCostPesewas * line.factor,
        line.listPricePesewas,
        lineTotal,
        margin,
        totalCogsForLine,
        tierId,
        line.unitId || null,
        input.workerId,
        input.workerId,
        input.deviceId,
      );

      // Stock movement is in CANONICAL units. Source unit recorded for audit.
      const sm = insertStockMovement(db, {
        productId: line.productId,
        locationId: input.locationId,
        quantity: line.quantityCanonical,
        reasonCode,
        shiftId: input.shiftId,
        workerId: input.workerId,
        saleId,
        unitCostPesewas: line.canonicalUnitCostPesewas,
        deviceId: input.deviceId,
      });
      if (line.unitId) {
        // Stash the source unit on the stock_movement row so reports can show
        // "1 crate sold (24 bottles canonical)".
        db.prepare('UPDATE stock_movements SET source_unit_id = ?, updated_at = ? WHERE id = ?')
          .run(line.unitId, new Date().toISOString(), sm.id);
      }
      if (!sm.id) throw new Error(`completeSale: stock movement insert returned no id`);
      if (isLedgerPostingEnabled(db, input.locationId)) {
        const valuation = recordInventoryValuationMovement(db, {
          stockMovementId: sm.id,
          // Any shortfall left at this point was confirmed, now or on the sale this replaces.
          allowUnrecordedStock: input.allowUnrecordedStock === true || shortfalls.length > 0,
          actorWorkerId: input.workerId,
          deviceId: input.deviceId,
        });
        const exactCogs = Math.abs(valuation.valueDeltaPesewas);
        // The movement records what actually left the valuation pool, as loss
        // movements do (valueStockMovementAndPostLossIfActive). Voids and returns
        // restore from this value; left at quantity x rounded unit cost, a crate
        // that left at 10000 came back at 10008 and inflated stock value.
        db.prepare('UPDATE stock_movements SET total_value_pesewas = ?, updated_at = ? WHERE id = ?')
          .run(valuation.valueDeltaPesewas, now, sm.id);
        // unit_cost_pesewas deliberately keeps the rounded snapshot. Dividing the
        // exact slice back into a per-unit figure would re-introduce rounding
        // (7 bottles of a 416.67-pesewa average can't reconcile); 0054 ties
        // margin to line_cogs instead, so no quantity can break the CHECK.
        db.prepare(
          `UPDATE sale_lines
              SET line_cogs_pesewas = ?, margin_pesewas = ?,
                  updated_at = ?, updated_by = ?
            WHERE id = ?`,
        ).run(exactCogs, lineTotal - exactCogs, now, input.workerId, lineId);
      }
    }

    // Bump customer balance by the CREDIT-tender portion only, not the
    // full sale total. For a split CASH 100 + CREDIT 500 sale the customer
    // owes 500, not 600 — the 100 cash is already in the till.
    if (isCredit && input.customerId) {
      if (creditAmount > 0) {
        db.prepare(
          `UPDATE customers
             SET current_balance_pesewas = current_balance_pesewas + ?,
                 updated_at = ?,
                 updated_by = ?
             WHERE id = ?`,
        ).run(creditAmount, now, input.workerId, input.customerId);
      }
    }

    // Prices a senior typed that differ from the catalog. Under lockPrices
    // (correction/edit) the caller records its own changes.
    const priceChanges = input.lockPrices ? [] : resolvedLines.flatMap((line, i) => (
      input.lines[i]!.priceSet && line.unitPricePesewas !== line.listPricePesewas
        ? [{
            productId: line.productId,
            productName: productRows.get(line.productId)!.name,
            unitName: line.unitName,
            quantity: line.quantityInUnit,
            listPricePesewas: line.listPricePesewas,
            unitPricePesewas: line.unitPricePesewas,
          }]
        : []
    ));
    if (priceChanges.length > 0) {
      const differencePesewas = priceChanges.reduce(
        (sum, c) => sum + (c.unitPricePesewas - c.listPricePesewas) * c.quantity, 0,
      );
      logAudit(db, {
        workerId: input.workerId,
        action: 'SALE_PRICE_SET',
        entityType: 'sales',
        entityId: saleId,
        afterValue: { lines: priceChanges, differencePesewas },
        deviceId: input.deviceId,
      });
      recordDirectAction(db, {
        kind: 'SALE_PRICE', entityId: saleId, saleId,
        workerId: input.workerId, locationId: input.locationId,
        summary: `Sale #${saleId.slice(-6)}: ` + priceChanges.map((c) => (
          `${c.productName} at ${formatMoneyWithCurrency(c.unitPricePesewas)} (catalog ${formatMoneyWithCurrency(c.listPricePesewas)})`
        )).join(', '),
        amountPesewas: differencePesewas,
        deviceId: input.deviceId,
      });
    }

    if (discount > 0) {
      logAudit(db, {
        workerId: input.workerId,
        action: 'DISCOUNT_APPLIED',
        entityType: 'sales',
        entityId: saleId,
        afterValue: {
          discountPesewas: discount,
          discountReason: input.discountReason ?? null,
          subtotalPesewas,
          supervisorWorkerId: input.supervisorWorkerId ?? null,
        },
        deviceId: input.deviceId,
      });
    }

    logAudit(db, {
      workerId: input.workerId,
      action: 'SALE_COMPLETED',
      entityType: 'sales',
      entityId: saleId,
      afterValue: {
        channel: input.channel,
        totalPesewas,
        paymentMethod: primary.method,
        paymentBreakdown: payments.map((p) => ({ method: p.method, amount: p.amountPesewas })),
        lineCount: input.lines.length,
        customerId: input.customerId ?? null,
        appliedTierCount: appliedTierIds.filter((id) => id !== null).length,
        unitsSummary: resolvedLines.map((l) => ({ unitName: l.unitName, quantityInUnit: l.quantityInUnit, canonicalQuantity: l.quantityCanonical })),
      },
      deviceId: input.deviceId,
    });

    postSaleIfActive(db, saleId, input.workerId, input.deviceId);
  });

  tx.immediate();

  // --- print receipt (outside the transaction) ------------------------------
  let customerName: string | null = null;
  if (input.customerId) {
    const r = db
      .prepare('SELECT display_name FROM customers WHERE id = ?')
      .get(input.customerId) as { display_name: string } | undefined;
    customerName = r?.display_name ?? null;
  }

  const cfg = getReceiptConfig(db);
  const receipt: SaleReceipt = {
    shopName: cfg.shopName || input.shopName,
    shopSubtitle: cfg.shopSubtitle ?? input.shopSubtitle ?? null,
    headerLine3: cfg.headerLine3,
    headerLine4: cfg.headerLine4,
    footerText: cfg.footerText,
    showCashier: cfg.showCashier,
    showChannel: cfg.showChannel,
    showCustomer: cfg.showCustomer,
    receiptId: saleId,
    correctedFromReceiptId: input.supersedesSaleId ?? null,
    workerName: input.workerName,
    saleAt: now,
    channel: input.channel,
    customerName,
    lines: resolvedLines.map((l) => {
      const baseName = productRows.get(l.productId)!.name;
      const isCanonical = !l.unitId || l.unitName === 'UNIT';
      return {
        quantity: l.quantityInUnit,
        name: isCanonical ? baseName : `${baseName} (${l.unitName})`,
        unitPricePesewas: l.unitPricePesewas,
        lineTotalPesewas: l.unitPricePesewas * l.quantityInUnit,
      };
    }),
    subtotalPesewas,
    discountPesewas: discount,
    totalPesewas,
    // VAT lines print only in the VAT build (zeros are suppressed by the formatter).
    taxablePesewas: vat.taxablePesewas,
    vatPesewas: vat.vatPesewas,
    nhilPesewas: vat.nhilPesewas,
    getfundPesewas: vat.getfundPesewas,
    showVatBreakdown: cfg.showVatBreakdown,
    vatRegistrationNumber: VAT_ENABLED && cfg.showVatBreakdown ? cfg.vatRegistrationNumber : null,
    payment: {
      method: primary.method,
      reference: primary.reference ?? null,
      cashGivenPesewas: primary.method === 'CASH' ? (primary.cashGivenPesewas ?? null) : null,
      changePesewas,
    },
    payments: payments.map((p) => ({
      method: p.method,
      amountPesewas: p.amountPesewas,
      reference: p.reference ?? null,
      cashGivenPesewas: p.method === 'CASH' ? (p.cashGivenPesewas ?? null) : null,
      changePesewas: (p.method === 'CASH' && p.cashGivenPesewas != null) ? (p.cashGivenPesewas - p.amountPesewas) : null,
    })),
  };

  // Route to the sale's station: phone (HTTP) sales print at the door so the
  // exit-check can clear them; desktop sales print at the counter.
  const station: Station = input.station ?? 'counter';

  return { saleId, totalPesewas, changePesewas, receipt, station };
}

/** Flip sales.printer_failed and queue a station-tagged reprint. Used by the
 *  sale path and the correction path on a printer failure. Its own transaction
 *  so a printer hiccup never rolls back a committed sale. */
export function flagReceiptFailed(
  db: DB,
  saleId: string,
  station: Station,
  printerError: string | undefined,
  workerId: string,
  deviceId: string,
): void {
  const tx = db.transaction(() => {
    db.prepare('UPDATE sales SET printer_failed = 1, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), saleId);
    db.prepare(
      `INSERT INTO pending_receipt_reprints
        (id, sale_id, reason, station_id, created_by, updated_by, device_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `prr-${uuidv4()}`,
      saleId,
      printerError ? printerError.slice(0, 80) : 'OFFLINE',
      station,
      workerId,
      workerId,
      deviceId,
    );
    logAudit(db, {
      workerId,
      action: 'SALE_RECEIPT_FAILED',
      entityType: 'sales',
      entityId: saleId,
      afterValue: { error: printerError ?? 'unknown' },
      deviceId,
    });
  });
  tx();
}

/**
 * Atomic sale + receipt print. The DB work is completeSaleCore (synchronous);
 * this wrapper prints after the commit and, on printer failure, flips
 * printer_failed and queues a reprint. The sale is NOT rolled back on a print
 * failure — we trust the DB write and let a supervisor reprint later.
 */
export async function completeSale(
  db: DB,
  input: CompleteSaleInput,
): Promise<CompleteSaleResult> {
  const core = completeSaleCore(db, input);
  const { saleId, receipt, station } = core;

  const printed = await autoPrintReceipt(db, {
    saleId, receipt, station, workerId: input.workerId, deviceId: input.deviceId,
  });

  return {
    saleId,
    totalPesewas: core.totalPesewas,
    changePesewas: core.changePesewas,
    ...printed,
    receipt,
    station,
  };
}

/**
 * Print a just-committed sale's receipt, unless the owner has set printing to
 * manual (Settings → Look & printers): then nothing is sent and no reprint is
 * queued, because nothing failed. A failure is flagged and queued.
 */
export async function autoPrintReceipt(db: DB, input: {
  saleId: string; receipt: SaleReceipt; station: Station; workerId: string; deviceId: string;
}): Promise<{ printerFailed: boolean; printerError?: string; printSkipped: boolean }> {
  if (!getReceiptConfig(db).autoPrint) return { printerFailed: false, printSkipped: true };
  let printerError: string | undefined;
  try {
    const result = await getPrinter(input.station).print(input.receipt);
    if (result.ok) return { printerFailed: false, printSkipped: false };
    printerError = `${result.reason}: ${result.message}`;
  } catch (err) {
    printerError = err instanceof Error ? err.message : String(err);
  }
  flagReceiptFailed(db, input.saleId, input.station, printerError, input.workerId, input.deviceId);
  return { printerFailed: true, printerError, printSkipped: false };
}

/**
 * Why this worker may not print this receipt, or null if they may. Seniors
 * always may. A cashier may only when printing is manual, and only the first
 * copy of a sale they rang on their open shift: a second copy could pass for
 * another sale's receipt at the door.
 */
export function receiptPrintRefusal(db: DB, saleId: string, worker: { workerId: string; role: string }): string | null {
  if (['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(worker.role)) return null;
  if (getReceiptConfig(db).autoPrint) {
    return `On-demand reprint requires SUPERVISOR or higher — your role is ${worker.role}.`;
  }
  const own = db.prepare(
    `SELECT 1 FROM sales s JOIN shifts sh ON sh.id = s.shift_id
      WHERE s.id = ? AND s.worker_id = ? AND s.voided = 0 AND sh.closed_at IS NULL`,
  ).get(saleId, worker.workerId);
  if (!own) return 'You can print receipts for your own sales on this shift. Ask a supervisor for this one.';
  const printed = db.prepare(
    `SELECT 1 FROM audit_log
      WHERE entity_type = 'sales' AND entity_id = ? AND action = 'RECEIPT_REPRINTED_ON_DEMAND'
        AND json_extract(after_value, '$.printed') = 1 LIMIT 1`,
  ).get(saleId);
  return printed ? 'This receipt was already printed. Ask a supervisor for another copy.' : null;
}

/** Convenience: read shop_name / shop_subtitle from device_config. */
export function getShopHeader(db: DB): { shopName: string; shopSubtitle: string | null } {
  const rows = db
    .prepare('SELECT key, value FROM device_config WHERE key IN (?, ?)')
    .all('shop_name', 'shop_subtitle') as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    shopName: map.get('shop_name') ?? 'COUNTER SHOP',
    shopSubtitle: map.get('shop_subtitle') ?? null,
  };
}

export interface SaleWithLinesForDuplicate {
  saleId: string;
  channel: SaleChannel;
  customerId: string | null;
  customerName: string | null;
  lines: Array<{
    saleLineId: string;
    productId: string; productSku: string; productName: string;
    quantity: number; unitPricePesewas: number; unitsOnHand: number;
    unitId: string | null; unitName: string; factor: number;
  }>;
}

/**
 * Fetch a sale's lines, suitable for "duplicate as new sale". Returns
 * channel + customer + each line with current stock so the renderer
 * can pre-fill the cart and warn if stock has changed since.
 */
export function getSaleWithLines(db: DB, saleId: string): SaleWithLinesForDuplicate {
  const sale = db
    .prepare(
      `SELECT s.id, s.channel, s.customer_id AS customerId, c.display_name AS customerName,
              s.location_id AS locationId
         FROM sales s
         LEFT JOIN customers c ON c.id = s.customer_id
         WHERE s.id = ?`,
    )
    .get(saleId) as
    | { id: string; channel: SaleChannel; customerId: string | null; customerName: string | null; locationId: string }
    | undefined;
  if (!sale) throw new Error(`getSaleWithLines: sale ${saleId} not found`);

  // applied_unit_id may be NULL on pre-0015 historic sales — surface that as
  // unitId=null + unitName='UNIT' + factor=1 so the duplicate path still
  // round-trips into a cart line with sensible defaults.
  const rows = db
    .prepare(
      `SELECT sl.id AS saleLineId, sl.product_id AS productId, p.sku AS productSku, p.name AS productName,
              sl.quantity, sl.unit_price_pesewas AS unitPricePesewas,
              sl.applied_unit_id AS unitId,
              COALESCE(pu.unit_name, 'UNIT') AS unitName,
              COALESCE(pu.conversion_factor, 1) AS factor
         FROM sale_lines sl
         JOIN products p ON p.id = sl.product_id
         LEFT JOIN product_units pu ON pu.id = sl.applied_unit_id
         WHERE sl.sale_id = ?
         ORDER BY sl.created_at ASC`,
    )
    .all(saleId) as Array<{
      saleLineId: string;
      productId: string; productSku: string; productName: string;
      quantity: number; unitPricePesewas: number;
      unitId: string | null; unitName: string; factor: number;
    }>;

  const lines = rows.map((r) => ({
    ...r,
    unitsOnHand: unitsOnHand(db, r.productId, sale.locationId),
  }));

  return {
    saleId: sale.id,
    channel: sale.channel,
    customerId: sale.customerId,
    customerName: sale.customerName,
    lines,
  };
}
