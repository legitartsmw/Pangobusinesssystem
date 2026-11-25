import { describe, expect, it } from 'vitest';
import { normaliseEmail, normalisePhone, normaliseTaxId } from './normalise.js';

describe('party normalisers', () => {
  it('normalises phones to E.164', () => {
    expect(normalisePhone('0999 123 456', '+265')).toBe('+265999123456');
    expect(normalisePhone('+265 (999) 123-456', null)).toBe('+265999123456');
    expect(normalisePhone('00265999123456', null)).toBe('+265999123456');
    expect(normalisePhone('+44 20 7946 0958', '+265')).toBe('+442079460958');
  });
  it('rejects ambiguous or malformed phones', () => {
    expect(normalisePhone('0999123456', null)).toBeNull(); // national, unknown country
    expect(normalisePhone('999123456', '+265')).toBeNull(); // no trunk prefix
    expect(normalisePhone('abc', '+265')).toBeNull();
    expect(normalisePhone('+12', null)).toBeNull();
    expect(normalisePhone('+1234567890123456', null)).toBeNull();
  });
  it('normalises emails and tax ids', () => {
    expect(normaliseEmail('  Ann@Example.COM ')).toBe('ann@example.com');
    expect(normaliseEmail('not-an-email')).toBeNull();
    expect(normaliseEmail('a@b')).toBeNull();
    expect(normaliseTaxId(' tpin 123-45/6 ')).toBe('TPIN123456');
    expect(normaliseTaxId('!!')).toBeNull();
  });
});
