import {
  ACCOUNT_ROLES,
  AccountPatch,
  AccountQuery,
  AccountRoleCode,
  NewAccount,
  RoleScopeQuery,
  SetRoleMapping,
} from '@sme/contracts';
import type {
  AccountDto,
  AccountRole,
  AccountRoleDto,
  ChartTemplateDto,
  RoleMappingDto,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService, IdentityService } from '@sme/foundation';
import { CHART_TEMPLATES } from './chart-templates.js';
import type { AccountRecord, AccountRepository, MappingRecord } from './account.repository.js';

const MAX_DEPTH = 6;

export const toAccountDto = (a: AccountRecord): AccountDto => ({ ...a });
const toMappingDto = (m: MappingRecord): RoleMappingDto => ({
  role: m.role,
  accountId: m.accountId,
  branchId: m.branchId,
  categoryId: m.categoryId,
});
const rule = (message: string, path: string, code: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path, code, message }]);

export class AccountService {
  constructor(
    private readonly repository: AccountRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- accounts ---------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<AccountDto[]> {
    const query = parseOrThrow(AccountQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return (await this.repository.list(tx, query)).map(toAccountDto);
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<AccountDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return toAccountDto(await this.require(tx, id));
  }

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<AccountDto> {
    const data = parseOrThrow(NewAccount, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    if (data.isControl && !data.isPostable)
      throw rule('A control account must accept postings.', 'isControl', 'control_not_postable');
    if (await this.repository.codeTaken(tx, data.code))
      throw new ConflictError('An account with this code already exists.');
    if (data.parentId) await this.checkParent(tx, data.parentId, data.type, null);
    const account: AccountRecord = {
      id: this.newId(),
      ...data,
      normalSide: data.type === 'asset' || data.type === 'expense' ? 'debit' : 'credit',
      status: 'active',
    };
    await this.repository.insert(tx, account);
    await this.audit.record(tx, {
      entityType: 'account',
      entityId: account.id,
      action: 'created',
      after: data,
    });
    await this.emit(tx, actorId, 'AccountCreated', account.id, {
      accountId: account.id,
      code: account.code,
    });
    return toAccountDto(account);
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<AccountDto> {
    const patch = parseOrThrow(AccountPatch, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const before = await this.require(tx, id);
    if (before.status === 'archived')
      throw rule('An archived account cannot be changed.', 'status', 'account_archived');
    const next = { ...before, ...patch };
    if (next.isControl && !next.isPostable)
      throw rule('A control account must accept postings.', 'isControl', 'control_not_postable');
    if (patch.code !== undefined && (await this.repository.codeTaken(tx, patch.code, id)))
      throw new ConflictError('An account with this code already exists.');
    if (patch.parentId !== undefined && patch.parentId !== null)
      await this.checkParent(tx, patch.parentId, before.type, id);
    if (patch.isPostable === true && (await this.repository.anyChildCount(tx, id)) > 0)
      throw rule(
        'An account with sub-accounts cannot take postings.',
        'isPostable',
        'has_children',
      );
    if (patch.isPostable === false && (await this.repository.mappingCountForAccount(tx, id)) > 0)
      throw rule(
        'The account plays a role, so it must accept postings.',
        'isPostable',
        'is_mapped',
      );
    if (patch.isPostable === false && (await this.repository.hasPostings(tx, id)))
      throw rule('The account already has postings.', 'isPostable', 'has_postings');
    await this.repository.update(tx, next);
    const changed = Object.keys(patch).filter(
      (k) =>
        (before as unknown as Record<string, unknown>)[k] !==
        (next as unknown as Record<string, unknown>)[k],
    );
    if (changed.length > 0) {
      const pick = (a: AccountRecord) =>
        Object.fromEntries(changed.map((k) => [k, (a as unknown as Record<string, unknown>)[k]]));
      await this.audit.record(tx, {
        entityType: 'account',
        entityId: id,
        action: 'updated',
        before: pick(before),
        after: pick(next),
      });
      await this.emit(tx, actorId, 'AccountUpdated', id, { accountId: id, changed });
    }
    return toAccountDto(next);
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<AccountDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const account = await this.require(tx, id);
    if (account.status === 'archived') return toAccountDto(account);
    if ((await this.repository.mappingCountForAccount(tx, id)) > 0)
      throw rule('The account plays a role. Map the role elsewhere first.', 'id', 'is_mapped');
    if ((await this.repository.activeChildCount(tx, id)) > 0)
      throw rule('Archive its sub-accounts first.', 'id', 'has_children');
    await this.repository.archive(tx, id);
    await this.audit.record(tx, {
      entityType: 'account',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    await this.emit(tx, actorId, 'AccountArchived', id, { accountId: id });
    return toAccountDto({ ...account, status: 'archived' });
  }

  // --- roles -----------------------------------------------------------------------------------

  async roles(tx: TenantExecutor, actorId: string): Promise<AccountRoleDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    const mappings = (await this.repository.mappings(tx)).map(toMappingDto);
    return (Object.keys(ACCOUNT_ROLES) as AccountRole[]).map((role) => ({
      role,
      label: ACCOUNT_ROLES[role].label,
      allowedTypes: [...ACCOUNT_ROLES[role].types],
      scopable: ACCOUNT_ROLES[role].scopable,
      mappings: mappings.filter((m) => m.role === role),
    }));
  }

  async mapRole(
    tx: TenantExecutor,
    actorId: string,
    roleInput: string,
    input: unknown,
  ): Promise<RoleMappingDto> {
    const role = this.parseRole(roleInput);
    const data = parseOrThrow(SetRoleMapping, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const def = ACCOUNT_ROLES[role];
    if (!def.scopable && (data.branchId || data.categoryId))
      throw rule(
        'This role cannot be narrowed to a branch or category.',
        'branchId',
        'not_scopable',
      );
    const account = await this.require(tx, data.accountId, 'accountId');
    if (account.status !== 'active')
      throw rule('The account is archived.', 'accountId', 'account_archived');
    if (!account.isPostable)
      throw rule('A header account cannot play a role.', 'accountId', 'not_postable');
    if (!(def.types as readonly string[]).includes(account.type))
      throw rule(
        `The ${role} role needs an account of type ${def.types.join(' or ')}.`,
        'accountId',
        'wrong_account_type',
      );
    let mapping: MappingRecord;
    try {
      mapping = await this.repository.upsertMapping(
        tx,
        this.newId(),
        role,
        account.id,
        data.branchId,
        data.categoryId,
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23503')
        throw new ValidationError('The branch or category was not found.', [
          { path: 'branchId', code: 'not_found', message: 'Unknown branch or category.' },
        ]);
      throw e;
    }
    await this.audit.record(tx, {
      entityType: 'account_mapping',
      entityId: mapping.id,
      action: 'mapped',
      after: { role, accountId: account.id, branchId: data.branchId, categoryId: data.categoryId },
    });
    await this.emit(
      tx,
      actorId,
      'AccountRoleMapped',
      mapping.id,
      { role, accountId: account.id },
      'AccountMapping',
    );
    return toMappingDto(mapping);
  }

  async unmapRole(
    tx: TenantExecutor,
    actorId: string,
    roleInput: string,
    input: unknown,
  ): Promise<void> {
    const role = this.parseRole(roleInput);
    const scope = parseOrThrow(RoleScopeQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const removed = await this.repository.deleteMapping(
      tx,
      role,
      scope.branchId ?? null,
      scope.categoryId ?? null,
    );
    if (!removed) throw new NotFoundError('That mapping does not exist.');
    await this.audit.record(tx, {
      entityType: 'account_mapping',
      entityId: removed.id,
      action: 'unmapped',
      before: { role, accountId: removed.accountId },
    });
    await this.emit(
      tx,
      actorId,
      'AccountRoleMapped',
      removed.id,
      { role, accountId: null },
      'AccountMapping',
    );
  }

  /**
   * For other modules (journal posting, payments): the account that plays `role` for this branch
   * and product category. Fails loudly: a posting must never fall back to a guessed account.
   */
  async resolveRole(
    tx: TenantExecutor,
    role: AccountRole,
    scope: { branchId?: string | null; categoryId?: string | null } = {},
  ): Promise<AccountDto> {
    const account = await this.repository.resolve(
      tx,
      role,
      scope.branchId ?? null,
      scope.categoryId ?? null,
    );
    if (!account)
      throw rule(`No account is mapped to the ${role} role.`, 'role', 'account_role_unmapped');
    return toAccountDto(account);
  }

  // --- templates -------------------------------------------------------------------------------

  async templates(tx: TenantExecutor, actorId: string): Promise<ChartTemplateDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return CHART_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      accountCount: t.accounts.length,
    }));
  }

  /** Loads a starting chart and maps its roles. Only into an empty chart, so it can never clash. */
  async applyTemplate(
    tx: TenantExecutor,
    actorId: string,
    templateId: string,
  ): Promise<AccountDto[]> {
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const template = CHART_TEMPLATES.find((t) => t.id === templateId);
    if (!template) throw new NotFoundError('That chart template does not exist.');
    if ((await this.repository.count(tx)) > 0)
      throw rule(
        'A template can only be applied to an empty chart.',
        'template',
        'chart_not_empty',
      );
    const ids = new Map<string, string>();
    const created: AccountRecord[] = [];
    for (const t of template.accounts) {
      const record: AccountRecord = {
        id: this.newId(),
        code: t.code,
        name: t.name,
        type: t.type,
        normalSide: t.type === 'asset' || t.type === 'expense' ? 'debit' : 'credit',
        parentId: t.parent ? (ids.get(t.parent) ?? null) : null,
        isPostable: t.postable ?? true,
        isControl: t.control ?? false,
        status: 'active',
      };
      ids.set(t.code, record.id);
      await this.repository.insert(tx, record);
      created.push(record);
      if (t.role)
        await this.repository.upsertMapping(tx, this.newId(), t.role, record.id, null, null);
    }
    await this.audit.record(tx, {
      entityType: 'account',
      entityId: null,
      action: 'template_applied',
      after: { template: template.id, accounts: created.length },
    });
    await this.emit(
      tx,
      actorId,
      'ChartTemplateApplied',
      tx.tenant.organizationId,
      { templateId: template.id, accounts: created.length },
      'ChartOfAccounts',
    );
    return created.map(toAccountDto);
  }

  // --- internals -------------------------------------------------------------------------------

  private parseRole(value: string): AccountRole {
    const parsed = AccountRoleCode.safeParse(value);
    if (!parsed.success) throw new NotFoundError('That account role does not exist.');
    return parsed.data;
  }

  private async require(tx: TenantExecutor, id: string, field = 'id'): Promise<AccountRecord> {
    const account = await this.repository.find(tx, id);
    if (!account) {
      if (field === 'id') throw new NotFoundError('The account was not found.');
      throw new ValidationError('The account was not found.', [
        { path: field, code: 'not_found', message: 'Unknown account.' },
      ]);
    }
    return account;
  }

  /** The parent must be an active header account of the same type, and the tree stays shallow. */
  private async checkParent(
    tx: TenantExecutor,
    parentId: string,
    type: string,
    selfId: string | null,
  ): Promise<void> {
    const chain = await this.repository.ancestors(tx, parentId);
    const parent = chain[0];
    if (!parent) throw rule('The parent account was not found.', 'parentId', 'parent_not_found');
    if (parent.status !== 'active')
      throw rule('The parent account is archived.', 'parentId', 'parent_archived');
    if (parent.type !== type)
      throw rule(
        'A sub-account must have the same type as its parent.',
        'parentId',
        'type_mismatch',
      );
    if (parent.isPostable)
      throw rule('Only a header account can have sub-accounts.', 'parentId', 'parent_postable');
    if (selfId && chain.some((a) => a.id === selfId))
      throw rule('An account cannot sit under itself.', 'parentId', 'cycle');
    if (chain.length >= MAX_DEPTH)
      throw rule(`The chart can be at most ${MAX_DEPTH} levels deep.`, 'parentId', 'too_deep');
  }

  private async emit(
    tx: TenantExecutor,
    actorId: string,
    type: string,
    id: string,
    payload: Record<string, unknown>,
    aggregateType = 'Account',
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: aggregateType, id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
