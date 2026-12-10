import { describe, expect, it } from 'vitest';
import { packFromPerPiece, perPieceFromPack, suggestUnitPrice } from './packPricing';

describe('perPieceFromPack', () => {
  it('divides a pack price into pieces', () => {
    expect(perPieceFromPack(12000, 24)).toBe(500);
  });
  it('rounds to the nearest pesewa', () => {
    expect(perPieceFromPack(10000, 24)).toBe(417); // 4.1666…
    expect(perPieceFromPack(10000, 3)).toBe(3333);
  });
  it('refuses a factor that is not a positive integer', () => {
    expect(() => perPieceFromPack(100, 0)).toThrow();
    expect(() => perPieceFromPack(100, 1.5)).toThrow();
  });
});

describe('packFromPerPiece', () => {
  it('multiplies', () => {
    expect(packFromPerPiece(500, 24)).toBe(12000);
  });
});

describe('suggestUnitPrice', () => {
  it('keeps the typed pack price for the same pack', () => {
    expect(suggestUnitPrice({ factor: 24, eachPesewas: 417, packFactor: 24, packPesewas: 10000 })).toBe(10000);
  });
  it('multiplies the per-piece price for any other size', () => {
    expect(suggestUnitPrice({ factor: 6, eachPesewas: 417, packFactor: 24, packPesewas: 10000 })).toBe(2502);
    expect(suggestUnitPrice({ factor: 12, eachPesewas: 500 })).toBe(6000);
  });
});
