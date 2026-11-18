import { describe, expect, it } from 'vitest';
import { scopeAllows, widestScope } from './scope.js';

const actor = { userId: 'u1', branchIds: ['b1', 'b2'] };

describe('scope evaluation', () => {
  it.each([
    ['organization', {}, true],
    ['organization', { branchId: 'zzz' }, true],
    ['branch', { branchId: 'b1' }, true],
    ['branch', { branchId: 'b3' }, false],
    ['branch', { branchId: null }, false],
    ['branch', {}, false],
    ['own', { ownerUserId: 'u1' }, true],
    ['own', { ownerUserId: 'u2' }, false],
    ['own', { ownerUserId: null }, false],
    ['own', { branchId: 'b1' }, false],
    [undefined, { ownerUserId: 'u1', branchId: 'b1' }, false],
  ] as const)('%s on %j -> %s', (granted, record, expected) => {
    expect(scopeAllows(granted, actor, record)).toBe(expected);
  });

  it('an actor with no branches never passes a branch check', () => {
    expect(scopeAllows('branch', { userId: 'u1', branchIds: [] }, { branchId: 'b1' })).toBe(false);
  });

  it('the widest scope wins', () => {
    expect(widestScope(['own', 'branch'])).toBe('branch');
    expect(widestScope(['own', 'organization', 'branch'])).toBe('organization');
    expect(widestScope([])).toBeUndefined();
  });
});
