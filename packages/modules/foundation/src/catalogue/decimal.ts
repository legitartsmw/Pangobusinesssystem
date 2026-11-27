/**
 * Exact decimal arithmetic for quantities and conversion factors, on BigInt. Floats never touch
 * these values: 0.1 dozen is exactly 1.2 pieces, not 1.2000000000000002.
 */
interface Decimal {
  units: bigint;
  scale: number;
}

const RE = /^(\d+)(?:\.(\d+))?$/;

export function parseDecimal(text: string): Decimal {
  const m = RE.exec(text);
  if (!m) throw new RangeError('Not a decimal number');
  const frac = m[2] ?? '';
  return { units: BigInt(`${m[1]}${frac}`), scale: frac.length };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

function roundDiv(n: bigint, d: bigint): bigint {
  // Half up for non-negative values.
  return (n * 2n + d) / (d * 2n);
}

function format(units: bigint, scale: number): string {
  const s = units.toString().padStart(scale + 1, '0');
  return scale === 0 ? s : `${s.slice(0, -scale)}.${s.slice(-scale)}`;
}

/** `quantity × factor`, rounded half up to `outScale` decimals (the quantity column has 4). */
export function multiplyDecimal(quantity: string, factor: string, outScale = 4): string {
  const q = parseDecimal(quantity);
  const f = parseDecimal(factor);
  const scale = q.scale + f.scale;
  const product = q.units * f.units;
  const out =
    scale <= outScale
      ? product * pow10(outScale - scale)
      : roundDiv(product, pow10(scale - outScale));
  return format(out, outScale);
}

/** `quantity ÷ factor`, rounded half up to `outScale` decimals. */
export function divideDecimal(quantity: string, factor: string, outScale = 4): string {
  const q = parseDecimal(quantity);
  const f = parseDecimal(factor);
  if (f.units === 0n) throw new RangeError('Division by zero');
  const numerator = q.units * pow10(f.scale + outScale);
  const denominator = f.units * pow10(q.scale);
  return format(roundDiv(numerator, denominator), outScale);
}
