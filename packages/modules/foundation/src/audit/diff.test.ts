import { describe, expect, it } from 'vitest';
import { diffRecords, redact } from './diff.js';

describe('audit diff and redaction', () => {
  it('keeps only changed fields', () => {
    expect(diffRecords({ a: 1, b: 'x', c: [1] }, { a: 1, b: 'y', c: [1] })).toEqual({
      before: { b: 'x' },
      after: { b: 'y' },
    });
  });
  it('keeps the whole record for creations and deletions', () => {
    expect(diffRecords(null, { a: 1 })).toEqual({ before: null, after: { a: 1 } });
    expect(diffRecords({ a: 1 }, undefined)).toEqual({ before: { a: 1 }, after: null });
  });
  it('records added and removed keys', () => {
    expect(diffRecords({ a: 1 }, { b: 2 })).toEqual({ before: { a: 1 }, after: { b: 2 } });
  });
  it('never keeps password, token, secret or hash fields at any depth', () => {
    const dirty = {
      name: 'n',
      passwordHash: 'h',
      nested: { sessionToken: 't', api_key: 'k', ok: 1, list: [{ secret: 's', v: 2 }] },
    };
    expect(redact(dirty)).toEqual({ name: 'n', nested: { ok: 1, list: [{ v: 2 }] } });
    expect(diffRecords({ passwordHash: 'a' }, { passwordHash: 'b' })).toEqual({
      before: {},
      after: {},
    });
  });
});
