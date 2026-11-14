import { describe, expect, it } from 'vitest';
import { Money, MoneyError, divideRounded } from './money.js';
import type { Currency } from './money.js';

const MWK: Currency = { code: 'MWK', exponent: 2 };
const JPY: Currency = { code: 'JPY', exponent: 0 };
const USD: Currency = { code: 'USD', exponent: 2 };

// Small deterministic PRNG so "property" tests are reproducible.
function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('Money construction', () => {
  it('accepts bigint and integer strings', () => {
    expect(Money.fromMinor(12550n, MWK).minor).toBe(12550n);
    expect(Money.fromMinor('-12550', MWK).minor).toBe(-12550n);
  });

  it('rejects JS numbers, floats, NaN and malformed strings', () => {
    for (const bad of [100, 1.5, NaN, Infinity, '1.5', '1e3', '', ' 5', '0x10', '--1']) {
      expect(() => Money.fromMinor(bad as never, MWK)).toThrow(MoneyError);
    }
  });

  it('rejects amounts outside the BIGINT range', () => {
    expect(Money.fromMinor(2n ** 63n - 1n, MWK).minor).toBe(2n ** 63n - 1n);
    expect(() => Money.fromMinor(2n ** 63n, MWK)).toThrow(/range/);
    expect(() => Money.fromMinor(-(2n ** 63n) - 1n, MWK)).toThrow(/range/);
  });

  it('rejects invalid currencies', () => {
    expect(() => Money.zero({ code: 'mwk', exponent: 2 })).toThrow(MoneyError);
    expect(() => Money.zero({ code: 'MWK', exponent: -1 })).toThrow(MoneyError);
    expect(() => Money.zero({ code: 'MWK', exponent: 2.5 })).toThrow(MoneyError);
    expect(() => Money.zero({ code: 'MWK', exponent: 7 })).toThrow(MoneyError);
  });
});

describe('Money decimal parsing and formatting', () => {
  it('parses and formats using the currency exponent', () => {
    expect(Money.parse('1250.50', MWK).minor).toBe(125050n);
    expect(Money.parse('1250.5', MWK).minor).toBe(125050n);
    expect(Money.parse('1250', MWK).minor).toBe(125000n);
    expect(Money.parse('-0.05', MWK).minor).toBe(-5n);
    expect(Money.parse('500', JPY).minor).toBe(500n);
    expect(Money.fromMinor(5n, MWK).toDecimalString()).toBe('0.05');
    expect(Money.fromMinor(-5n, MWK).toDecimalString()).toBe('-0.05');
    expect(Money.fromMinor(125050n, MWK).toDecimalString()).toBe('1250.50');
    expect(Money.fromMinor(500n, JPY).toDecimalString()).toBe('500');
    expect(Money.fromMinor(125050n, MWK).toString()).toBe('1250.50 MWK');
  });

  it('never silently rounds excess precision', () => {
    expect(() => Money.parse('1.005', MWK)).toThrow(/decimal places/);
    expect(() => Money.parse('1.5', JPY)).toThrow(/decimal places/);
  });

  it('rejects malformed decimals', () => {
    for (const bad of ['', 'abc', '1.', '.5', '1,000.00', '1e5', '+5']) {
      expect(() => Money.parse(bad, MWK)).toThrow(MoneyError);
    }
  });

  it('round-trips parse(toDecimalString)', () => {
    const random = prng(7);
    for (let i = 0; i < 500; i++) {
      const minor = BigInt(Math.floor((random() - 0.5) * 2 ** 40));
      const money = Money.fromMinor(minor, MWK);
      expect(Money.parse(money.toDecimalString(), MWK).equals(money)).toBe(true);
    }
  });
});

describe('Money arithmetic', () => {
  it('adds, subtracts, negates and compares', () => {
    const a = Money.fromMinor(1000n, MWK);
    const b = Money.fromMinor(250n, MWK);
    expect(a.add(b).minor).toBe(1250n);
    expect(a.subtract(b).minor).toBe(750n);
    expect(b.subtract(a).minor).toBe(-750n);
    expect(a.negate().minor).toBe(-1000n);
    expect(a.negate().abs().equals(a)).toBe(true);
    expect(a.compare(b)).toBe(1);
    expect(b.compare(a)).toBe(-1);
    expect(a.compare(a)).toBe(0);
    expect(Money.zero(MWK).isZero()).toBe(true);
    expect(b.subtract(a).isNegative()).toBe(true);
  });

  it('refuses to mix currencies', () => {
    const mwk = Money.fromMinor(100n, MWK);
    const usd = Money.fromMinor(100n, USD);
    expect(() => mwk.add(usd)).toThrow(/mismatch/);
    expect(() => mwk.subtract(usd)).toThrow(/mismatch/);
    expect(() => mwk.compare(usd)).toThrow(/mismatch/);
    expect(mwk.equals(usd)).toBe(false);
  });

  it('detects overflow instead of wrapping', () => {
    const max = Money.fromMinor(2n ** 63n - 1n, MWK);
    expect(() => max.add(Money.fromMinor(1n, MWK))).toThrow(/range/);
  });

  it('is immutable: operations return new values', () => {
    const a = Money.fromMinor(100n, MWK);
    a.add(Money.fromMinor(1n, MWK));
    expect(a.minor).toBe(100n);
  });
});

describe('rounding', () => {
  // value = n/d, expected results per mode
  const cases: Array<[bigint, bigint, Record<string, bigint>]> = [
    [5n, 2n, { half_up: 3n, half_even: 2n, down: 2n, up: 3n }], // 2.5
    [7n, 2n, { half_up: 4n, half_even: 4n, down: 3n, up: 4n }], // 3.5
    [-5n, 2n, { half_up: -3n, half_even: -2n, down: -2n, up: -3n }], // -2.5
    [-7n, 2n, { half_up: -4n, half_even: -4n, down: -3n, up: -4n }], // -3.5
    [4n, 3n, { half_up: 1n, half_even: 1n, down: 1n, up: 2n }], // 1.33
    [5n, 3n, { half_up: 2n, half_even: 2n, down: 1n, up: 2n }], // 1.67
    [6n, 3n, { half_up: 2n, half_even: 2n, down: 2n, up: 2n }], // exact
    [5n, -2n, { half_up: -3n, half_even: -2n, down: -2n, up: -3n }], // negative divisor
  ];
  it.each(cases)('divideRounded(%s, %s)', (n, d, expected) => {
    for (const [mode, value] of Object.entries(expected)) {
      expect(divideRounded(n, d, mode as 'half_up')).toBe(value);
    }
  });

  it('rejects division by zero', () => {
    expect(() => divideRounded(1n, 0n, 'half_up')).toThrow(/zero/);
  });

  it('applies a basis-point rate with explicit rounding', () => {
    // 16.5% VAT-style rate on 10.01 (1001 minor): 1001 * 1650 / 10000 = 165.165 -> 165
    const base = Money.fromMinor(1001n, MWK);
    expect(base.multiplyRatio(1650n, 10000n).minor).toBe(165n);
    expect(base.multiplyRatio(1650n, 10000n, 'up').minor).toBe(166n);
  });
});

describe('allocate', () => {
  it('splits evenly without losing a unit', () => {
    const parts = Money.fromMinor(100n, MWK).allocate([1n, 1n, 1n]);
    expect(parts.map((p) => p.minor)).toEqual([34n, 33n, 33n]);
  });

  it('respects weights and negative amounts', () => {
    expect(
      Money.fromMinor(100n, MWK)
        .allocate([70n, 30n])
        .map((p) => p.minor),
    ).toEqual([70n, 30n]);
    expect(
      Money.fromMinor(-100n, MWK)
        .allocate([1n, 1n, 1n])
        .map((p) => p.minor),
    ).toEqual([-34n, -33n, -33n]);
  });

  it('gives zero weights nothing and handles zero amounts', () => {
    expect(
      Money.fromMinor(10n, MWK)
        .allocate([0n, 1n])
        .map((p) => p.minor),
    ).toEqual([0n, 10n]);
    expect(
      Money.zero(MWK)
        .allocate([1n, 2n])
        .map((p) => p.minor),
    ).toEqual([0n, 0n]);
  });

  it('rejects empty, negative and all-zero weights', () => {
    const m = Money.fromMinor(100n, MWK);
    expect(() => m.allocate([])).toThrow(MoneyError);
    expect(() => m.allocate([1n, -1n])).toThrow(MoneyError);
    expect(() => m.allocate([0n, 0n])).toThrow(MoneyError);
  });

  it('property: parts always sum exactly to the total and are never negative-weighted', () => {
    const random = prng(42);
    for (let run = 0; run < 2000; run++) {
      const total = BigInt(Math.floor((random() - 0.5) * 2 ** 36));
      const count = 1 + Math.floor(random() * 8);
      const weights = Array.from({ length: count }, () => BigInt(Math.floor(random() * 1000)));
      if (weights.every((w) => w === 0n)) weights[0] = 1n;
      const parts = Money.fromMinor(total, MWK).allocate(weights);
      expect(parts.reduce((sum, p) => sum + p.minor, 0n)).toBe(total);
      expect(parts).toHaveLength(count);
      parts.forEach((part, i) => {
        // each part is within one minor unit of its exact proportional share
        const sumW = weights.reduce((s, w) => s + w, 0n);
        const exact = (total * (weights[i] ?? 0n)) / sumW;
        const diff = part.minor - exact;
        expect(diff >= -1n && diff <= 1n).toBe(true);
      });
    }
  });
});

describe('DTO conversion', () => {
  it('serialises as an integer string plus currency, including via JSON.stringify', () => {
    const money = Money.fromMinor(12550n, MWK);
    expect(money.toDto()).toEqual({ amount: '12550', currency: 'MWK' });
    expect(JSON.stringify({ total: money })).toBe('{"total":{"amount":"12550","currency":"MWK"}}');
  });

  it('round-trips and rejects a currency mismatch', () => {
    const money = Money.fromMinor(-42n, MWK);
    expect(Money.fromDto(money.toDto(), MWK).equals(money)).toBe(true);
    expect(() => Money.fromDto({ amount: '1', currency: 'USD' }, MWK)).toThrow(/Currency/);
  });
});
