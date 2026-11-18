import type { PermissionScope } from '@sme/contracts';

const RANK: Record<PermissionScope, number> = { own: 0, branch: 1, organization: 2 };

/** The widest scope wins when several roles grant the same permission. */
export function widestScope(scopes: readonly PermissionScope[]): PermissionScope | undefined {
  return scopes.reduce<PermissionScope | undefined>(
    (best, scope) => (best === undefined || RANK[scope] > RANK[best] ? scope : best),
    undefined,
  );
}

export interface ScopeActor {
  userId: string;
  branchIds: readonly string[];
}
export interface ScopedRecord {
  /** The user who created or owns the record, when that is meaningful. */
  ownerUserId?: string | null;
  branchId?: string | null;
}

/**
 * Whether an actor holding a permission at `granted` scope may act on `record`.
 * Organisation scope covers every record of the (already row-level-secured) organisation.
 * Branch scope needs the record to carry a branch the actor belongs to; own scope needs the actor
 * to be the owner. Anything unknown is denied.
 */
export function scopeAllows(
  granted: PermissionScope | undefined,
  actor: ScopeActor,
  record: ScopedRecord,
): boolean {
  switch (granted) {
    case 'organization':
      return true;
    case 'branch':
      return record.branchId != null && actor.branchIds.includes(record.branchId);
    case 'own':
      return record.ownerUserId != null && record.ownerUserId === actor.userId;
    default:
      return false;
  }
}
