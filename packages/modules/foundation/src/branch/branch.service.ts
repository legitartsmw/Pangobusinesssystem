import { BranchPatch, NewBranch, SetMemberBranches } from '@sme/contracts';
import type {
  BranchArchivedPayload,
  BranchCreatedPayload,
  BranchUpdatedPayload,
  MembershipBranchesChangedPayload,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService } from '../audit/audit.service.js';
import type { IdentityService } from '../identity/identity.service.js';
import { scopeAllows } from '../identity/scope.js';
import type { BranchRecord, BranchRepository } from './branch.repository.js';

const rule = (code: string, message: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path: '', code, message }]);

const snapshot = (b: BranchRecord) => ({
  code: b.code,
  name: b.name,
  address: b.address,
  isHeadOffice: b.isHeadOffice,
  status: b.status,
});

export const HEAD_OFFICE_CODE = 'HO';

/**
 * Branches and user-branch assignment. Reads honour the caller's scope: a user whose
 * `branches.view` is branch-scoped sees only the branches they are assigned to, and an
 * unassigned branch is "not found" rather than "forbidden".
 */
export class BranchService {
  constructor(
    private readonly repository: BranchRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit?: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- reads ----------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string): Promise<BranchRecord[]> {
    const scope = await this.identity.scopeOf(tx, actorId, 'branches.view');
    if (!scope) throw new ForbiddenError();
    if (scope === 'organization') return this.repository.list(tx);
    if (scope === 'own') return []; // branches have no owner
    return this.repository.list(tx, await this.repository.branchIdsOfUser(tx, actorId));
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<BranchRecord> {
    const scope = await this.identity.scopeOf(tx, actorId, 'branches.view');
    if (!scope) throw new ForbiddenError();
    await this.assertScope(tx, actorId, scope, id);
    return this.existing(tx, id);
  }

  // --- writes ---------------------------------------------------------------------------------

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<BranchRecord> {
    const data = parseOrThrow(NewBranch, input);
    const scope = await this.identity.scopeOf(tx, actorId, 'branches.manage');
    // A new branch is outside every branch scope, so only organisation-wide managers may add one.
    if (scope !== 'organization') throw new ForbiddenError();
    await this.assertCodeFree(tx, data.code);
    const noHeadOffice = (await this.repository.findHeadOffice(tx)) === undefined;
    return this.insert(tx, actorId, { ...data, isHeadOffice: noHeadOffice });
  }

  /** Registration: the head-office branch every organisation starts with. */
  async createHeadOffice(tx: TenantExecutor, actorId: string): Promise<BranchRecord> {
    return this.insert(tx, actorId, {
      code: HEAD_OFFICE_CODE,
      name: 'Head Office',
      address: '',
      isHeadOffice: true,
    });
  }

  /** Registration: head office exists from day one and the founding owner works in it. */
  async bootstrapHeadOffice(
    tx: TenantExecutor,
    actorId: string,
    membershipId: string,
  ): Promise<void> {
    const branch = await this.createHeadOffice(tx, actorId);
    await this.repository.replaceMembershipBranches(tx, membershipId, [branch.id]);
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<BranchRecord> {
    const patch = parseOrThrow(BranchPatch, input);
    await this.manageScope(tx, actorId, id);
    const branch = await this.existing(tx, id);
    if (branch.status === 'archived')
      throw rule('branch_archived', 'Archived branches cannot change.');

    const changed: BranchUpdatedPayload['changed'] = [];
    if (patch.code !== undefined && patch.code !== branch.code) {
      await this.assertCodeFree(tx, patch.code, id);
      changed.push('code');
    }
    if (patch.name !== undefined && patch.name !== branch.name) changed.push('name');
    if (patch.address !== undefined && patch.address !== branch.address) changed.push('address');
    await this.repository.update(tx, id, patch);

    if (patch.isHeadOffice && !branch.isHeadOffice) {
      const current = await this.repository.findHeadOffice(tx);
      if (current) await this.repository.setHeadOffice(tx, current.id, false);
      await this.repository.setHeadOffice(tx, id, true);
      changed.push('isHeadOffice');
    }
    if (changed.length > 0) {
      const payload: BranchUpdatedPayload = { branchId: id, changed };
      await this.emit(tx, 'BranchUpdated', id, payload, actorId);
    }
    const after = await this.existing(tx, id);
    if (changed.length > 0) {
      await this.audit?.record(tx, {
        entityType: 'branch',
        entityId: id,
        action: 'updated',
        before: snapshot(branch),
        after: snapshot(after),
      });
    }
    return after;
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<BranchRecord> {
    await this.manageScope(tx, actorId, id);
    const branch = await this.existing(tx, id);
    if (branch.status === 'archived') return branch;
    if (branch.isHeadOffice) {
      throw rule(
        'head_office_required',
        'Make another branch the head office before archiving this one.',
      );
    }
    if ((await this.repository.countActiveMembers(tx, id)) > 0) {
      throw rule('branch_has_users', 'Reassign the users of this branch before archiving it.');
    }
    await this.repository.archive(tx, id);
    const payload: BranchArchivedPayload = { branchId: id, code: branch.code };
    await this.emit(tx, 'BranchArchived', id, payload, actorId);
    await this.audit?.record(tx, {
      entityType: 'branch',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    return this.existing(tx, id);
  }

  /** Replaces the branches a user is assigned to. */
  async setMemberBranches(
    tx: TenantExecutor,
    actorId: string,
    membershipId: string,
    input: unknown,
  ): Promise<string[]> {
    const data = parseOrThrow(SetMemberBranches, input);
    const scope = await this.identity.scopeOf(tx, actorId, 'users.assign_roles');
    if (!scope) throw new ForbiddenError();
    if (!(await this.repository.findMembership(tx, membershipId))) {
      throw new NotFoundError('The user was not found.');
    }
    const next = [...new Set(data.branchIds)];
    for (const id of next) {
      const branch = await this.repository.find(tx, id);
      if (!branch || branch.status !== 'active')
        throw new NotFoundError('The branch was not found.');
      // A branch-scoped administrator can only hand out branches they hold themselves.
      await this.assertScope(tx, actorId, scope, id);
    }
    const current = await this.repository.branchIdsOfMembership(tx, membershipId);
    await this.repository.replaceMembershipBranches(tx, membershipId, next);
    const payload: MembershipBranchesChangedPayload = {
      membershipId,
      added: next.filter((id) => !current.includes(id)),
      removed: current.filter((id) => !next.includes(id)),
    };
    if (payload.added.length > 0 || payload.removed.length > 0) {
      await this.emit(
        tx,
        'MembershipBranchesChanged',
        membershipId,
        payload,
        actorId,
        'Membership',
      );
      await this.audit?.record(tx, {
        entityType: 'membership',
        entityId: membershipId,
        action: 'branches_changed',
        before: { branchIds: [...current].sort() },
        after: { branchIds: [...next].sort() },
      });
    }
    return next;
  }

  async branchesOfMembership(tx: TenantExecutor, membershipId: string): Promise<string[]> {
    if (!(await this.repository.findMembership(tx, membershipId))) {
      throw new NotFoundError('The user was not found.');
    }
    return this.repository.branchIdsOfMembership(tx, membershipId);
  }

  // --- internals --------------------------------------------------------------------------------

  private async insert(
    tx: TenantExecutor,
    actorId: string,
    data: { code: string; name: string; address: string; isHeadOffice: boolean },
  ): Promise<BranchRecord> {
    const branch: BranchRecord = { id: this.newId(), status: 'active', ...data };
    await this.repository.insert(tx, branch);
    const payload: BranchCreatedPayload = {
      branchId: branch.id,
      code: branch.code,
      name: branch.name,
      isHeadOffice: branch.isHeadOffice,
    };
    await this.emit(tx, 'BranchCreated', branch.id, payload, actorId);
    await this.audit?.record(tx, {
      entityType: 'branch',
      entityId: branch.id,
      action: 'created',
      after: snapshot(branch),
    });
    return branch;
  }

  private async existing(tx: TenantExecutor, id: string): Promise<BranchRecord> {
    const branch = await this.repository.find(tx, id);
    if (!branch) throw new NotFoundError('The branch was not found.');
    return branch;
  }

  private async assertCodeFree(tx: TenantExecutor, code: string, exceptId?: string): Promise<void> {
    if (await this.repository.codeTaken(tx, code, exceptId)) {
      throw new ConflictError('A branch with this code already exists.');
    }
  }

  private async assertScope(
    tx: TenantExecutor,
    actorId: string,
    scope: 'own' | 'branch' | 'organization',
    branchId: string,
  ): Promise<void> {
    const branchIds = scope === 'branch' ? await this.repository.branchIdsOfUser(tx, actorId) : [];
    if (!scopeAllows(scope, { userId: actorId, branchIds }, { branchId })) {
      throw new NotFoundError('The branch was not found.');
    }
  }

  private async manageScope(tx: TenantExecutor, actorId: string, branchId: string): Promise<void> {
    const scope = await this.identity.scopeOf(tx, actorId, 'branches.manage');
    if (!scope) throw new ForbiddenError();
    await this.assertScope(tx, actorId, scope, branchId);
  }

  private async emit(
    tx: TenantExecutor,
    type: string,
    aggregateId: string,
    payload: object,
    actorId: string,
    aggregateType = 'Branch',
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: aggregateType, id: aggregateId },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
