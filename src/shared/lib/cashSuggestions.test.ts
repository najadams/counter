import { describe, expect, it } from 'vitest';
import { cashSuggestions } from './cashSuggestions';

describe('cashSuggestions', () => {
  it('rounds the total up to amounts notes can make', () => {
    expect(cashSuggestions(11050)).toEqual([11500, 12000, 15000]);
    expect(cashSuggestions(1600)).toEqual([2000, 5000, 10000]);
  });
  it('leaves out the exact total, which has its own button', () => {
    expect(cashSuggestions(2000)).toEqual([5000, 10000, 20000]);
    expect(cashSuggestions(20000)).toEqual([]);
  });
  it('has nothing to suggest for an empty total', () => {
    expect(cashSuggestions(0)).toEqual([]);
  });
});
