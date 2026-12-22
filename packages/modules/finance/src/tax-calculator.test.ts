import { describe, expect, it } from 'vitest';
import { divRound, taxForLine } from './tax-calculator.js';

describe('tax calculator (P2-LN04)', () => {
  it('rounds half away from zero', () => {
    expect(divRound(5n, 10n)).toBe(1n);
    expect(divRound(4n, 10n)).toBe(0n);
    expect(divRound(-5n, 10n)).toBe(-1n);
    expect(divRound(-4n, 10n)).toBe(0n);
    expect(divRound(15n, 10n)).toBe(2n);
  });

  it('adds exclusive tax on top', () => {
    expect(taxForLine(10_000n, 1650, 'exclusive')).toEqual({
      net: 10_000n,
      tax: 1_650n,
      gross: 11_650n,
    });
    // 0.5 rounds up: 1 * 16.5% = 0.165 -> 0; 3 * 16.5% = 0.495 -> 0; 4 * 16.5% = 0.66 -> 1
    expect(taxForLine(3n, 1650, 'exclusive').tax).toBe(0n);
    expect(taxForLine(4n, 1650, 'exclusive').tax).toBe(1n);
  });

  it('extracts inclusive tax so net + tax equals the gross exactly', () => {
    expect(taxForLine(11_650n, 1650, 'inclusive')).toEqual({
      net: 10_000n,
      tax: 1_650n,
      gross: 11_650n,
    });
    expect(taxForLine(1_000n, 1650, 'inclusive')).toEqual({
      net: 858n,
      tax: 142n,
      gross: 1_000n,
    });
  });

  it('zero rate is a no-op and negative amounts mirror positive ones', () => {
    expect(taxForLine(999n, 0, 'inclusive')).toEqual({ net: 999n, tax: 0n, gross: 999n });
    const pos = taxForLine(12_345n, 1650, 'exclusive');
    const neg = taxForLine(-12_345n, 1650, 'exclusive');
    expect(neg.tax).toBe(-pos.tax);
  });

  it('holds its invariants over many random lines and handles huge amounts', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 2000; i++) {
      const amount = BigInt(rnd(100_000_000));
      const rate = rnd(3000);
      const ex = taxForLine(amount, rate, 'exclusive');
      expect(ex.net + ex.tax).toBe(ex.gross);
      const inc = taxForLine(amount, rate, 'inclusive');
      expect(inc.net + inc.tax).toBe(amount);
      expect(inc.tax >= 0n && inc.tax <= amount).toBe(true);
    }
    const big = taxForLine(999_999_999_999_999_999n, 1650, 'exclusive');
    expect(big.gross - big.net).toBe(big.tax);
  });
});
