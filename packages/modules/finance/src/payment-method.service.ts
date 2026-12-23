import { NewPaymentMethod, PaymentMethodPatch, PaymentMethodQuery } from '@sme/contracts';
import type { PaymentMethodDto } from '@sme/contracts';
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
import type { AccountRepository } from './account.repository.js';
import type { PaymentMethodRecord, PaymentMethodRepository } from './payment-method.repository.js';

const rule = (message: string, path: string, code: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path, code, message }]);

export class PaymentMethodService {
  constructor(
    private readonly repository: PaymentMethodRepository,
    private readonly accounts: AccountRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<PaymentMethodDto[]> {
    const q = parseOrThrow(PaymentMethodQuery, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.view');
    return (await this.repository.list(tx, q)).map((m) => ({ ...m }));
  }

  /** For sales, invoices and supplier payments: the method, which must be usable right now. */
  async resolveUsable(
    tx: TenantExecutor,
    id: string,
    branchId: string | null,
  ): Promise<PaymentMethodRecord> {
    const m = await this.repository.find(tx, id);
    if (!m) throw rule('Payment method not found.', 'paymentMethodId', 'not_found');
    if (m.status !== 'active')
      throw rule('The payment method is archived.', 'paymentMethodId', 'method_archived');
    if (m.branchId !== null && m.branchId !== branchId)
      throw rule('The payment method is not available here.', 'paymentMethodId', 'wrong_branch');
    return m;
  }

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<PaymentMethodDto> {
    const data = parseOrThrow(NewPaymentMethod, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    if (await this.repository.codeTaken(tx, data.code))
      throw new ConflictError('A payment method with this code already exists.');
    await this.checkAccount(tx, data.accountId);
    const record: PaymentMethodRecord = { id: this.newId(), ...data, status: 'active' };
    await this.write(() => this.repository.insert(tx, record));
    await this.audit.record(tx, {
      entityType: 'payment_method',
      entityId: record.id,
      action: 'created',
      after: data,
    });
    await this.emit(tx, actorId, 'PaymentMethodCreated', record.id, {
      paymentMethodId: record.id,
      code: record.code,
      kind: record.kind,
    });
    return { ...record };
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<PaymentMethodDto> {
    const patch = parseOrThrow(PaymentMethodPatch, input);
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const before = await this.require(tx, id);
    if (before.status === 'archived')
      throw rule('An archived payment method cannot be changed.', 'status', 'method_archived');
    if (patch.givesChange && before.kind !== 'cash')
      throw rule('Only cash can give change.', 'givesChange', 'not_cash');
    if (patch.accountId !== before.accountId) await this.checkAccount(tx, patch.accountId);
    const next: PaymentMethodRecord = { ...before, ...patch };
    await this.write(() => this.repository.update(tx, next));
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter(
      (k) => before[k] !== next[k],
    );
    if (changed.length > 0) {
      const pick = (m: PaymentMethodRecord) => Object.fromEntries(changed.map((k) => [k, m[k]]));
      await this.audit.record(tx, {
        entityType: 'payment_method',
        entityId: id,
        action: 'updated',
        before: pick(before),
        after: pick(next),
      });
      await this.emit(tx, actorId, 'PaymentMethodUpdated', id, { paymentMethodId: id, changed });
    }
    return { ...next };
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<PaymentMethodDto> {
    await this.identity.requirePermission(tx, actorId, 'accounting.accounts.manage');
    const m = await this.require(tx, id);
    if (m.status === 'archived') return { ...m };
    await this.repository.archive(tx, id);
    await this.audit.record(tx, {
      entityType: 'payment_method',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    await this.emit(tx, actorId, 'PaymentMethodArchived', id, { paymentMethodId: id });
    return { ...m, status: 'archived' };
  }

  // --- internals -------------------------------------------------------------------------------

  /** Money is held in an active, postable asset account. */
  private async checkAccount(tx: TenantExecutor, accountId: string): Promise<void> {
    const account = await this.accounts.find(tx, accountId);
    if (!account) throw rule('Account not found.', 'accountId', 'not_found');
    if (account.status !== 'active')
      throw rule('The account is archived.', 'accountId', 'account_archived');
    if (!account.isPostable)
      throw rule('A header account cannot hold money.', 'accountId', 'not_postable');
    if (account.type !== 'asset')
      throw rule('A payment method must use an asset account.', 'accountId', 'not_asset');
  }

  private async write(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (e) {
      if ((e as { code?: string }).code === '23503')
        throw new ValidationError('The branch was not found.', [
          { path: 'branchId', code: 'not_found', message: 'Unknown branch.' },
        ]);
      throw e;
    }
  }

  private async require(tx: TenantExecutor, id: string): Promise<PaymentMethodRecord> {
    const m = await this.repository.find(tx, id);
    if (!m) throw new NotFoundError('Payment method not found.');
    return m;
  }

  private async emit(
    tx: TenantExecutor,
    actorId: string,
    type: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: 'PaymentMethod', id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
