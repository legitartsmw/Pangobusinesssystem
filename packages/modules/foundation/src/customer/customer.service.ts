import { CustomerPatch, CustomerQuery, NewCustomer } from '@sme/contracts';
import type {
  CustomerArchivedPayload,
  CustomerCreatedPayload,
  CustomerDto,
  CustomerUpdatedPayload,
  DuplicateWarning,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditRecord } from '../audit/diff.js';
import type { AuditService } from '../audit/audit.service.js';
import type { IdentityService } from '../identity/identity.service.js';
import type { OrgDefaults, PartyRecord } from '../party/party.repository.js';
import type { PartyService } from '../party/party.service.js';
import type { CustomerRecord, CustomerRepository } from './customer.repository.js';

/** Fields that identify a person: the audit trail records that they changed, never their value. */
const PII = ['taxId', 'email', 'phones', 'addresses', 'legalName'] as const;

const rule = (code: string, message: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path: '', code, message }]);

export function toCustomerDto(
  c: CustomerRecord,
  currency: string,
  warnings?: DuplicateWarning[],
): CustomerDto {
  return {
    id: c.id,
    partyId: c.partyId,
    displayName: c.displayName,
    legalName: c.legalName,
    taxId: c.taxId,
    email: c.email,
    phones: c.phones,
    addresses: c.addresses,
    paymentTermsDays: c.paymentTermsDays,
    creditLimit:
      c.creditLimitMinor === null ? null : { amount: c.creditLimitMinor.toString(), currency },
    tags: c.tags,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    ...(warnings ? { warnings } : {}),
  };
}

/** The audit view of a customer: PII values are replaced by a marker of what happened to them. */
function auditView(c: CustomerRecord | null): AuditRecord | null {
  if (!c) return null;
  return {
    displayName: c.displayName,
    status: c.status,
    paymentTermsDays: c.paymentTermsDays,
    creditLimitMinor: c.creditLimitMinor?.toString() ?? null,
    tags: c.tags,
    taxId: c.taxId,
    email: c.email,
    phones: c.phones,
    addresses: c.addresses,
    legalName: c.legalName,
  };
}
function maskPii(
  before: AuditRecord | null,
  after: AuditRecord,
): { before: AuditRecord | null; after: AuditRecord } {
  const b = before ? { ...before } : null;
  const a = { ...after };
  for (const key of PII) {
    const changed = JSON.stringify(b?.[key]) !== JSON.stringify(a[key]);
    if (!changed) {
      if (b) b[key] = '[redacted]';
      a[key] = '[redacted]';
    } else {
      if (b) b[key] = '[redacted: previous value]';
      a[key] = b ? '[redacted: changed]' : '[redacted: set]';
    }
  }
  return { before: b, after: a };
}

export class CustomerService {
  constructor(
    private readonly repository: CustomerRepository,
    private readonly parties: PartyService,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- reads ----------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<CustomerDto[]> {
    const query = parseOrThrow(CustomerQuery, input);
    await this.identity.requirePermission(tx, actorId, 'customers.view');
    const { currency } = await this.parties.orgDefaults(tx);
    return (await this.repository.search(tx, query)).map((c) => toCustomerDto(c, currency));
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<CustomerDto> {
    await this.identity.requirePermission(tx, actorId, 'customers.view');
    const { currency } = await this.parties.orgDefaults(tx);
    return toCustomerDto(await this.existing(tx, id), currency);
  }

  // --- writes ---------------------------------------------------------------------------------

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<CustomerDto> {
    const data = parseOrThrow(NewCustomer, input);
    await this.identity.requirePermission(tx, actorId, 'customers.manage');
    const defaults = await this.parties.orgDefaults(tx);
    const contact = this.parties.normalise(data, defaults);
    const creditLimitMinor = this.creditLimit(data.creditLimit, defaults);

    const party = await this.parties.create(tx, contact);
    const customer: Pick<
      CustomerRecord,
      'id' | 'partyId' | 'paymentTermsDays' | 'creditLimitMinor' | 'tags'
    > = {
      id: this.newId(),
      partyId: party.id,
      paymentTermsDays: data.paymentTermsDays,
      creditLimitMinor,
      tags: [...new Set(data.tags)],
    };
    await this.repository.insert(tx, customer);
    const created = await this.existing(tx, customer.id);

    const payload: CustomerCreatedPayload = { customerId: created.id, partyId: party.id };
    await this.emit(tx, 'CustomerCreated', created.id, payload, actorId);
    const masked = maskPii(null, auditView(created) as AuditRecord);
    await this.audit.record(tx, {
      entityType: 'customer',
      entityId: created.id,
      action: 'created',
      after: masked.after,
    });
    return toCustomerDto(
      created,
      defaults.currency,
      await this.parties.duplicateWarnings(tx, party),
    );
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<CustomerDto> {
    const patch = parseOrThrow(CustomerPatch, input);
    await this.identity.requirePermission(tx, actorId, 'customers.manage');
    const before = await this.existing(tx, id);
    if (before.status === 'archived')
      throw rule('customer_archived', 'Archived customers cannot change.');
    const defaults = await this.parties.orgDefaults(tx);

    const contact = this.parties.normalise(
      {
        displayName: patch.displayName ?? before.displayName,
        legalName: patch.legalName !== undefined ? patch.legalName : before.legalName,
        taxId: patch.taxId !== undefined ? patch.taxId : before.taxId,
        email: patch.email !== undefined ? patch.email : before.email,
        phones: patch.phones ?? before.phones,
        addresses: patch.addresses ?? before.addresses,
      },
      defaults,
    );
    const party: PartyRecord = { id: before.partyId, ...contact };
    await this.parties.update(tx, party);
    await this.repository.update(tx, {
      id,
      paymentTermsDays: patch.paymentTermsDays ?? before.paymentTermsDays,
      creditLimitMinor:
        patch.creditLimit !== undefined
          ? this.creditLimit(patch.creditLimit, defaults)
          : before.creditLimitMinor,
      tags: patch.tags ? [...new Set(patch.tags)] : before.tags,
    });

    const after = await this.existing(tx, id);
    const changed = Object.keys(auditView(after) as AuditRecord).filter(
      (k) =>
        JSON.stringify((auditView(before) as AuditRecord)[k]) !==
        JSON.stringify((auditView(after) as AuditRecord)[k]),
    );
    if (changed.length > 0) {
      const payload: CustomerUpdatedPayload = { customerId: id, changed };
      await this.emit(tx, 'CustomerUpdated', id, payload, actorId);
      const masked = maskPii(auditView(before), auditView(after) as AuditRecord);
      await this.audit.record(tx, {
        entityType: 'customer',
        entityId: id,
        action: 'updated',
        before: masked.before,
        after: masked.after,
      });
    }
    return toCustomerDto(after, defaults.currency, await this.parties.duplicateWarnings(tx, party));
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<CustomerDto> {
    await this.identity.requirePermission(tx, actorId, 'customers.manage');
    const customer = await this.existing(tx, id);
    const { currency } = await this.parties.orgDefaults(tx);
    if (customer.status === 'archived') return toCustomerDto(customer, currency);
    await this.repository.archive(tx, id);
    const payload: CustomerArchivedPayload = { customerId: id };
    await this.emit(tx, 'CustomerArchived', id, payload, actorId);
    await this.audit.record(tx, {
      entityType: 'customer',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    return toCustomerDto(await this.existing(tx, id), currency);
  }

  // --- internals --------------------------------------------------------------------------------

  private async existing(tx: TenantExecutor, id: string): Promise<CustomerRecord> {
    const customer = await this.repository.find(tx, id);
    if (!customer) throw new NotFoundError('The customer was not found.');
    return customer;
  }

  private creditLimit(
    limit: { amount: string; currency: string } | null,
    defaults: OrgDefaults,
  ): bigint | null {
    if (limit === null) return null;
    const fail = (message: string) =>
      new ValidationError('The credit limit is invalid.', [
        { path: 'creditLimit', code: 'invalid_credit_limit', message },
      ]);
    if (limit.currency !== defaults.currency)
      throw fail(`Credit limits are in ${defaults.currency}.`);
    const minor = BigInt(limit.amount);
    if (minor < 0n) throw fail('The credit limit cannot be negative.');
    return minor;
  }

  private async emit(
    tx: TenantExecutor,
    type: string,
    id: string,
    payload: object,
    actorId: string,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: 'Customer', id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
