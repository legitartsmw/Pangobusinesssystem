import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_STATUS, ErrorEnvelope } from './errors.js';
import { MoneyDto } from './money.js';

describe('error contracts', () => {
  it('maps every code to a 4xx/5xx HTTP status', () => {
    for (const code of ERROR_CODES) {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(ERROR_STATUS[code]).toBeLessThan(600);
    }
  });

  it('accepts a well-formed envelope and rejects an unknown code', () => {
    const body = {
      error: { code: 'validation_failed', message: 'bad', details: [], requestId: 'req_1' },
    };
    expect(ErrorEnvelope.safeParse(body).success).toBe(true);
    expect(
      ErrorEnvelope.safeParse({ error: { ...body.error, code: 'something_else' } }).success,
    ).toBe(false);
  });
});

describe('MoneyDto', () => {
  it('accepts integer strings and rejects numbers and decimals', () => {
    expect(MoneyDto.safeParse({ amount: '125000', currency: 'MWK' }).success).toBe(true);
    expect(MoneyDto.safeParse({ amount: '-5', currency: 'MWK' }).success).toBe(true);
    expect(MoneyDto.safeParse({ amount: 125000, currency: 'MWK' }).success).toBe(false);
    expect(MoneyDto.safeParse({ amount: '12.50', currency: 'MWK' }).success).toBe(false);
    expect(MoneyDto.safeParse({ amount: '1', currency: 'mwk' }).success).toBe(false);
  });
});
