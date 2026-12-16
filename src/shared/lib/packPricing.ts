// Prices for a product are stored per canonical (smallest) unit, but shops
// usually know what a whole pack costs and sells for: GH¢120 for a crate of
// 24. These helpers turn a pack price into the per-piece price Counter stores,
// and a per-piece price into what a bigger unit should sell for.
//
// All amounts are integer pesewas (CLAUDE.md §5).

/** Per-piece price from a pack price, rounded to the nearest pesewa. */
export function perPieceFromPack(packPesewas: number, factor: number): number {
  if (!Number.isInteger(factor) || factor <= 0) throw new Error('factor must be a positive integer');
  return Math.round(packPesewas / factor);
}

/** What a unit holding `factor` pieces costs at `eachPesewas` a piece. */
export function packFromPerPiece(eachPesewas: number, factor: number): number {
  if (!Number.isInteger(factor) || factor <= 0) throw new Error('factor must be a positive integer');
  return eachPesewas * factor;
}

/**
 * Suggested price for a new unit of `factor` pieces. When the prices were
 * typed for a pack of `packFactor` and this unit is that pack, the typed pack
 * price is used as-is, so a GH¢100 crate of 24 stays GH¢100 rather than
 * 24 × 4.17 = GH¢100.08.
 */
export function suggestUnitPrice(opts: {
  factor: number;
  eachPesewas: number;
  packFactor?: number | null;
  packPesewas?: number | null;
}): number {
  const { factor, eachPesewas, packFactor, packPesewas } = opts;
  if (packFactor != null && packPesewas != null && factor === packFactor) return packPesewas;
  return packFromPerPiece(eachPesewas, factor);
}

/** One selling price to check against cost: `factor` pieces for `pricePesewas`. */
export interface SellingPrice {
  label: string;
  factor: number;
  pricePesewas: number;
}

/**
 * The selling prices that are below what their pieces cost at
 * `costEachPesewas` a piece. A cost per piece is rounded, so a pack priced at
 * exactly its cost (GH¢100 for 24 at 4.17) is not reported: up to half a
 * pesewa a piece is allowed. A price of 0 means "not set" and is skipped.
 *
 * Mainly catches a whole pack's cost saved as the cost of one piece: a coke
 * at 125.00 a piece that sells for 22.00 loses on every sale.
 */
export function pricesBelowCost(costEachPesewas: number, prices: SellingPrice[]): SellingPrice[] {
  if (!(costEachPesewas > 0)) return [];
  return prices.filter((p) =>
    p.pricePesewas > 0 && p.factor > 0 &&
    costEachPesewas * p.factor - p.pricePesewas > p.factor / 2);
}
