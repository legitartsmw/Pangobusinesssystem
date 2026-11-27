import { describe, expect, it } from 'vitest';
import { divideDecimal, multiplyDecimal, parseDecimal } from './decimal.js';

describe('exact decimal conversion maths', () => {
  it('multiplies without binary floating point error', () => {
    expect(multiplyDecimal('0.1', '12')).toBe('1.2000');
    expect(multiplyDecimal('0.3', '3')).toBe('0.9000'); // 0.1 * 3 style errors in floats
    expect(multiplyDecimal('1000', '1000')).toBe('1000000.0000');
    expect(multiplyDecimal('2.5', '0.4')).toBe('1.0000');
  });
  it('rounds half up at four decimals', () => {
    expect(multiplyDecimal('0.0001', '0.5')).toBe('0.0001'); // 0.00005 -> 0.0001
    expect(multiplyDecimal('0.0001', '0.49999999')).toBe('0.0000');
    expect(multiplyDecimal('1', '0.33333333')).toBe('0.3333');
    expect(multiplyDecimal('1', '0.66666667')).toBe('0.6667');
  });
  it('divides with the same rounding (derived reverse conversion)', () => {
    expect(divideDecimal('12', '12')).toBe('1.0000');
    expect(divideDecimal('1', '3')).toBe('0.3333');
    expect(divideDecimal('2', '3')).toBe('0.6667');
    expect(divideDecimal('1', '1000')).toBe('0.0010');
    expect(divideDecimal('5', '0.5')).toBe('10.0000');
  });
  it('handles large values and rejects malformed input', () => {
    expect(multiplyDecimal('99999999999999.9999', '1')).toBe('99999999999999.9999');
    expect(parseDecimal('007.50')).toEqual({ units: 750n, scale: 2 });
    expect(() => parseDecimal('1e3')).toThrow(RangeError);
    expect(() => parseDecimal('-1')).toThrow(RangeError);
    expect(() => divideDecimal('1', '0')).toThrow(/zero/);
  });
  it('round-trips a conversion within rounding', () => {
    const pieces = multiplyDecimal('2.5', '12'); // 2.5 dozen
    expect(pieces).toBe('30.0000');
    expect(divideDecimal(pieces, '12')).toBe('2.5000');
  });
});
