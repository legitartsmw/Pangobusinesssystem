/**
 * Exact tax arithmetic on integer minor units (ADR-0006). Rounding is half-up (half away from
 * zero) and happens once per line; document totals are sums of rounded lines, so a receipt always
 * adds up to what was printed on it.
 */
const BPS = 10_000n;

/** Round `numerator / denominator` (denominator > 0) half away from zero. */
export const divRound = (numerator: bigint, denominator: bigint): bigint => {
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const q = (2n * n + denominator) / (2n * denominator);
  return negative ? -q : q;
};

export interface LineTax {
  net: bigint;
  tax: bigint;
  gross: bigint;
}

export const taxForLine = (
  amount: bigint,
  rateBps: number,
  pricing: 'exclusive' | 'inclusive',
): LineTax => {
  const rate = BigInt(rateBps);
  if (pricing === 'exclusive') {
    const tax = divRound(amount * rate, BPS);
    return { net: amount, tax, gross: amount + tax };
  }
  const tax = divRound(amount * rate, BPS + rate);
  return { net: amount - tax, tax, gross: amount };
};
