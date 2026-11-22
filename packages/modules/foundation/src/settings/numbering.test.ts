import { SequenceConfig, parseTemplate } from '@sme/contracts';
import { describe, expect, it } from 'vitest';
import { counterKey, formatDocumentNumber } from './numbering.js';

const base = {
  prefix: 'INV',
  template: '{PREFIX}-{YYYY}-{SEQ}',
  padding: 5,
  periodReset: 'yearly',
  branchScoped: false,
} as const;
const d = new Date('2026-03-09T10:00:00Z');

describe('document numbering', () => {
  it('renders tokens and pads the sequence', () => {
    expect(formatDocumentNumber(base, { sequence: 42, date: d })).toBe('INV-2026-00042');
    expect(
      formatDocumentNumber(
        { prefix: 'X', template: '{BRANCH}/{YY}{MM}/{SEQ}', padding: 3 },
        { sequence: 1234, branchCode: 'LLW', date: d },
      ),
    ).toBe('LLW/2603/1234');
  });
  it('keys counters by branch and period', () => {
    expect(counterKey({ periodReset: 'never', branchScoped: false }, 'b1', d)).toBe('|');
    expect(counterKey({ periodReset: 'yearly', branchScoped: true }, 'b1', d)).toBe('b1|2026');
    expect(counterKey({ periodReset: 'monthly', branchScoped: false }, 'b1', d)).toBe('|2026-03');
  });
  it('parses templates and rejects bad ones', () => {
    expect(parseTemplate('A-{SEQ}')).toEqual({ parts: [{ literal: 'A-' }, { token: 'SEQ' }] });
    expect(parseTemplate('{NOPE}')).toHaveProperty('error');
    expect(parseTemplate('a{SEQ')).toHaveProperty('error');
    expect(parseTemplate('a<b>{SEQ}')).toHaveProperty('error');
  });
  it('requires a number token and period tokens that keep numbers unique', () => {
    const bad = (c: object) => SequenceConfig.safeParse({ ...base, ...c }).success;
    expect(bad({})).toBe(true);
    expect(bad({ template: '{PREFIX}' })).toBe(false);
    expect(bad({ template: '{PREFIX}-{SEQ}' })).toBe(false); // yearly without a year
    expect(bad({ template: '{YYYY}-{SEQ}', periodReset: 'monthly' })).toBe(false);
    expect(bad({ template: '{BRANCH}-{SEQ}', periodReset: 'never' })).toBe(false);
    expect(bad({ template: '{BRANCH}-{SEQ}', periodReset: 'never', branchScoped: true })).toBe(
      true,
    );
    expect(bad({ padding: 0 })).toBe(false);
  });
});
