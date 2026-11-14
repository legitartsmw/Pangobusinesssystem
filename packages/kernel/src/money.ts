import type { MoneyDto } from '@sme/contracts';

/**
 * Money in integer minor units (ADR-0006). No floating point exists anywhere in this file.
 * Amounts must fit PostgreSQL BIGINT so every value is storable.
 */
export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

export interface Currency {
  /** ISO 4217 code, e.g. MWK */
  readonly code: string;
  /** Digits after the decimal point (MWK: 2). Comes from the `currencies` table, not constants. */
  readonly exponent: number;
}

export type RoundingMode = 'half_up' | 'half_even' | 'down' | 'up';

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

function assertCurrency(currency: Currency): void {
  if (!/^[A-Z]{3}$/.test(currency.code)) throw new MoneyError('Invalid currency code');
  if (!Number.isInteger(currency.exponent) || currency.exponent < 0 || currency.exponent > 6) {
    throw new MoneyError('Currency exponent must be an integer between 0 and 6');
  }
}

/** Divides n by d (d != 0) rounding the quotient per `mode`. "up"/"down" are away from/toward zero. */
export function divideRounded(n: bigint, d: bigint, mode: RoundingMode): bigint {
  if (d === 0n) throw new MoneyError('Division by zero');
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  const abs = negative ? -n : n;
  let quotient = abs / d;
  const remainder = abs % d;
  if (remainder !== 0n) {
    const twice = remainder * 2n;
    switch (mode) {
      case 'down':
        break;
      case 'up':
        quotient += 1n;
        break;
      case 'half_up':
        if (twice >= d) quotient += 1n;
        break;
      case 'half_even':
        if (twice > d || (twice === d && quotient % 2n === 1n)) quotient += 1n;
        break;
    }
  }
  return negative ? -quotient : quotient;
}

export class Money {
  private constructor(
    readonly minor: bigint,
    readonly currency: Currency,
  ) {}

  private static create(minor: bigint, currency: Currency): Money {
    assertCurrency(currency);
    if (minor < INT64_MIN || minor > INT64_MAX) {
      throw new MoneyError('Amount is outside the supported range');
    }
    return new Money(minor, currency);
  }

  /** `minor` must be a bigint or an integer string. JS numbers are rejected on purpose. */
  static fromMinor(minor: bigint | string, currency: Currency): Money {
    if (typeof minor === 'bigint') return Money.create(minor, currency);
    if (typeof minor === 'string' && /^-?\d+$/.test(minor)) {
      return Money.create(BigInt(minor), currency);
    }
    throw new MoneyError(
      'Minor amount must be a bigint or an integer string (numbers are rejected)',
    );
  }

  static zero(currency: Currency): Money {
    return Money.create(0n, currency);
  }

  /** Parses a decimal string such as "1250.50". More fraction digits than the exponent is an error, never silent rounding. */
  static parse(decimal: string, currency: Currency): Money {
    assertCurrency(currency);
    const match = typeof decimal === 'string' ? /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimal) : null;
    if (!match) throw new MoneyError('Amount must be a decimal string such as "1250.50"');
    const [, sign = '', whole = '0', fraction = ''] = match;
    if (fraction.length > currency.exponent) {
      throw new MoneyError(
        `Amount has more than ${currency.exponent} decimal places for ${currency.code}`,
      );
    }
    const digits = BigInt(whole + fraction.padEnd(currency.exponent, '0'));
    return Money.create(sign === '-' ? -digits : digits, currency);
  }

  static fromDto(dto: MoneyDto, currency: Currency): Money {
    if (dto.currency !== currency.code) throw new MoneyError('Currency does not match');
    return Money.fromMinor(dto.amount, currency);
  }

  toDto(): MoneyDto {
    return { amount: this.minor.toString(), currency: this.currency.code };
  }

  toJSON(): MoneyDto {
    return this.toDto();
  }

  toDecimalString(): string {
    const negative = this.minor < 0n;
    const digits = (negative ? -this.minor : this.minor).toString();
    const { exponent } = this.currency;
    let text = digits;
    if (exponent > 0) {
      const padded = digits.padStart(exponent + 1, '0');
      text = `${padded.slice(0, -exponent)}.${padded.slice(-exponent)}`;
    }
    return negative ? `-${text}` : text;
  }

  toString(): string {
    return `${this.toDecimalString()} ${this.currency.code}`;
  }

  private assertSame(other: Money): void {
    if (
      other.currency.code !== this.currency.code ||
      other.currency.exponent !== this.currency.exponent
    ) {
      throw new MoneyError(`Currency mismatch: ${this.currency.code} vs ${other.currency.code}`);
    }
  }

  add(other: Money): Money {
    this.assertSame(other);
    return Money.create(this.minor + other.minor, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSame(other);
    return Money.create(this.minor - other.minor, this.currency);
  }

  negate(): Money {
    return Money.create(-this.minor, this.currency);
  }

  abs(): Money {
    return this.minor < 0n ? this.negate() : this;
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  isNegative(): boolean {
    return this.minor < 0n;
  }

  compare(other: Money): -1 | 0 | 1 {
    this.assertSame(other);
    return this.minor < other.minor ? -1 : this.minor > other.minor ? 1 : 0;
  }

  equals(other: Money): boolean {
    return (
      other.currency.code === this.currency.code &&
      other.currency.exponent === this.currency.exponent &&
      other.minor === this.minor
    );
  }

  /** this * numerator / denominator with explicit rounding (e.g. tax: numerator = rate in basis points, denominator = 10000). */
  multiplyRatio(numerator: bigint, denominator: bigint, mode: RoundingMode = 'half_up'): Money {
    return Money.create(divideRounded(this.minor * numerator, denominator, mode), this.currency);
  }

  /**
   * Splits the amount in proportion to `weights` (largest-remainder method). The parts always
   * sum exactly to the original amount: no minor unit is created or lost.
   */
  allocate(weights: readonly bigint[]): Money[] {
    if (weights.length === 0) throw new MoneyError('At least one weight is required');
    if (weights.some((weight) => weight < 0n)) throw new MoneyError('Weights must not be negative');
    const total = weights.reduce((sum, weight) => sum + weight, 0n);
    if (total === 0n) throw new MoneyError('Weights must not all be zero');

    const negative = this.minor < 0n;
    const abs = negative ? -this.minor : this.minor;
    const shares = weights.map((weight) => (abs * weight) / total);
    const remainders = weights.map((weight, index) => ({
      index,
      remainder: (abs * weight) % total,
    }));
    let leftover = abs - shares.reduce((sum, share) => sum + share, 0n);

    remainders.sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
    for (const { index } of remainders) {
      if (leftover === 0n) break;
      shares[index] = (shares[index] ?? 0n) + 1n;
      leftover -= 1n;
    }
    return shares.map((share) => Money.create(negative ? -share : share, this.currency));
  }
}
