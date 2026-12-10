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
