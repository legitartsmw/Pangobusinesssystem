import {
  BankDetails,
  NewSupplier,
  PartyRoleRequest,
  SETTINGS,
  SupplierPatch,
  SupplierQuery,
} from '@sme/contracts';
import type {
  SupplierArchivedPayload,
  SupplierCreatedPayload,
  SupplierDto,
  SupplierUpdatedPayload,
} from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  uuidv7,
} from '@sme/kernel';
import type { FieldCipher, OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService } from '../audit/audit.service.js';
import { maskChanged } from '../audit/diff.js';
import type { AuditRecord } from '../audit/diff.js';
import type { IdentityService } from '../identity/identity.service.js';
import type { PartyRecord } from '../party/party.repository.js';
import type { PartyService } from '../party/party.service.js';
import type { SettingsRepository } from '../settings/settings.repository.js';
import type { SupplierRecord, SupplierRepository } from './supplier.repository.js';

/** Fields whose values never reach the audit trail: it records that they changed, nothing more. */
const SENSITIVE = ['taxId', 'email', 'phones', 'addresses', 'legalName', 'bank'] as const;

const rule = (code: string, message: string): BusinessRuleViolation =>
  new BusinessRuleViolation(message, [{ path: '', code, message }]);

const auditView = (s: SupplierRecord | null): AuditRecord | null =>
  s && {
    displayName: s.displayName,
    status: s.status,
    paymentTermsDays: s.paymentTermsDays,
    leadTimeDays: s.leadTimeDays,
    taxId: s.taxId,
    email: s.email,
    phones: s.phones,
    addresses: s.addresses,
    legalName: s.legalName,
    // Only a ciphertext digest-free marker: whether bank details exist and which last four they end in
    // is enough to see that they changed; the details themselves are never copied.
    bank: s.bankDetailsEncrypted,
  };

/** Suppliers: a party role with payment terms, lead time and encrypted bank details. */
export class SupplierService {
  constructor(
    private readonly repository: SupplierRepository,
    private readonly parties: PartyService,
    private readonly settings: SettingsRepository,
    private readonly cipher: FieldCipher,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- reads ----------------------------------------------------------------------------------

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<SupplierDto[]> {
    const query = parseOrThrow(SupplierQuery, input);
    await this.identity.requirePermission(tx, actorId, 'suppliers.view');
    const canSeeBank = await this.canSeeBank(tx, actorId);
    return (await this.repository.search(tx, query)).map((s) => this.toDto(tx, s, canSeeBank));
  }

  async get(tx: TenantExecutor, actorId: string, id: string): Promise<SupplierDto> {
    await this.identity.requirePermission(tx, actorId, 'suppliers.view');
    return this.toDto(tx, await this.existing(tx, id), await this.canSeeBank(tx, actorId));
  }

  // --- writes ---------------------------------------------------------------------------------

  async create(tx: TenantExecutor, actorId: string, input: unknown): Promise<SupplierDto> {
    const data = parseOrThrow(NewSupplier, input);
    await this.identity.requirePermission(tx, actorId, 'suppliers.manage');
    if (data.bankDetails) await this.requireBankRight(tx, actorId);
    const defaults = await this.parties.orgDefaults(tx);
    const contact = this.parties.normalise(data, defaults);
    const id = this.newId();
    const bank = data.bankDetails ? await this.checkedBank(tx, data.bankDetails, id) : null;
    const party = await this.parties.create(tx, contact);
    return this.register(tx, actorId, party, id, data, bank);
  }

  /** Makes an existing party (for example a customer) a supplier too: one party, two roles. */
  async linkParty(
    tx: TenantExecutor,
    actorId: string,
    partyId: string,
    input: unknown,
  ): Promise<SupplierDto> {
    const data = parseOrThrow(PartyRoleRequest, input);
    if (data.role !== 'supplier') throw new Error('Not a supplier role request');
    await this.identity.requirePermission(tx, actorId, 'suppliers.manage');
    const party = await this.parties.find(tx, partyId);
    if (!party) throw new NotFoundError('The party was not found.');
    if (await this.repository.findByParty(tx, partyId))
      throw new ConflictError('This party is already a supplier.');
    return this.register(tx, actorId, party, this.newId(), data, null);
  }

  async update(
    tx: TenantExecutor,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<SupplierDto> {
    const patch = parseOrThrow(SupplierPatch, input);
    await this.identity.requirePermission(tx, actorId, 'suppliers.manage');
    if (patch.bankDetails !== undefined) await this.requireBankRight(tx, actorId);
    const before = await this.existing(tx, id);
    if (before.status === 'archived')
      throw rule('supplier_archived', 'Archived suppliers cannot change.');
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

    let bank = {
      bankDetailsEncrypted: before.bankDetailsEncrypted,
      bankName: before.bankName,
      bankAccountLast4: before.bankAccountLast4,
    };
    if (patch.bankDetails !== undefined) {
      bank = patch.bankDetails
        ? await this.checkedBank(tx, patch.bankDetails, id)
        : { bankDetailsEncrypted: null, bankName: null, bankAccountLast4: null };
    }
    await this.repository.update(tx, {
      id,
      paymentTermsDays: patch.paymentTermsDays ?? before.paymentTermsDays,
      leadTimeDays: patch.leadTimeDays ?? before.leadTimeDays,
      ...bank,
    });

    const after = await this.existing(tx, id);
    const b = auditView(before) as AuditRecord;
    const a = auditView(after) as AuditRecord;
    const changed = Object.keys(a).filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
    if (changed.length > 0) {
      const payload: SupplierUpdatedPayload = {
        supplierId: id,
        changed: changed.map((k) => (k === 'bank' ? 'bankDetails' : k)),
      };
      await this.emit(tx, 'SupplierUpdated', id, payload, actorId);
      const masked = maskChanged(b, a, SENSITIVE);
      await this.audit.record(tx, {
        entityType: 'supplier',
        entityId: id,
        action: 'updated',
        before: masked.before,
        after: masked.after,
      });
    }
    return this.toDto(
      tx,
      after,
      await this.canSeeBank(tx, actorId),
      await this.parties.duplicateWarnings(tx, party),
    );
  }

  async archive(tx: TenantExecutor, actorId: string, id: string): Promise<SupplierDto> {
    await this.identity.requirePermission(tx, actorId, 'suppliers.manage');
    const supplier = await this.existing(tx, id);
    const canSeeBank = await this.canSeeBank(tx, actorId);
    if (supplier.status === 'archived') return this.toDto(tx, supplier, canSeeBank);
    await this.repository.archive(tx, id);
    const payload: SupplierArchivedPayload = { supplierId: id };
    await this.emit(tx, 'SupplierArchived', id, payload, actorId);
    await this.audit.record(tx, {
      entityType: 'supplier',
      entityId: id,
      action: 'archived',
      before: { status: 'active' },
      after: { status: 'archived' },
    });
    return this.toDto(tx, await this.existing(tx, id), canSeeBank);
  }

  // --- internals --------------------------------------------------------------------------------

  private async register(
    tx: TenantExecutor,
    actorId: string,
    party: PartyRecord,
    id: string,
    data: { paymentTermsDays: number; leadTimeDays: number },
    bank: { bankDetailsEncrypted: string; bankName: string; bankAccountLast4: string } | null,
  ): Promise<SupplierDto> {
    await this.repository.insert(tx, {
      id,
      partyId: party.id,
      paymentTermsDays: data.paymentTermsDays,
      leadTimeDays: data.leadTimeDays,
      bankDetailsEncrypted: bank?.bankDetailsEncrypted ?? null,
      bankName: bank?.bankName ?? null,
      bankAccountLast4: bank?.bankAccountLast4 ?? null,
    });
    const created = await this.existing(tx, id);
    const payload: SupplierCreatedPayload = { supplierId: id, partyId: party.id };
    await this.emit(tx, 'SupplierCreated', id, payload, actorId);
    const masked = maskChanged(null, auditView(created) as AuditRecord, SENSITIVE);
    await this.audit.record(tx, {
      entityType: 'supplier',
      entityId: id,
      action: 'created',
      after: masked.after,
    });
    return this.toDto(
      tx,
      created,
      await this.canSeeBank(tx, actorId),
      await this.parties.duplicateWarnings(tx, party),
    );
  }

  /** Validates the account number against the organisation's pattern; returns the encrypted value. */
  private async checkedBank(
    tx: TenantExecutor,
    details: BankDetails,
    supplierId: string,
  ): Promise<{ bankDetailsEncrypted: string; bankName: string; bankAccountLast4: string }> {
    const parsed = parseOrThrow(BankDetails, details);
    const stored = (await this.settings.settings(tx)).get('bank_account_pattern');
    const pattern =
      typeof stored === 'string' ? stored : (SETTINGS.bank_account_pattern.default as string);
    if (!new RegExp(pattern).test(parsed.accountNumber)) {
      throw new ValidationError('The bank details are invalid.', [
        {
          path: 'bankDetails.accountNumber',
          code: 'invalid_bank_account',
          message: 'The account number does not match the required format.',
        },
      ]);
    }
    const plain = JSON.stringify(parsed);
    return {
      // New suppliers encrypt in `register` once their id exists; updates encrypt right away.
      bankDetailsEncrypted: supplierId
        ? this.cipher.encrypt(plain, this.context(tx, supplierId))
        : plain,
      bankName: parsed.bankName,
      bankAccountLast4: parsed.accountNumber.replace(/[\s-]/g, '').slice(-4),
    };
  }

  private context = (tx: TenantExecutor, supplierId: string): string =>
    `supplier.bank:${tx.tenant.organizationId}:${supplierId}`;

  private async canSeeBank(tx: TenantExecutor, actorId: string): Promise<boolean> {
    return (await this.identity.permissionsOf(tx, actorId)).has('suppliers.bank.read');
  }

  private async requireBankRight(tx: TenantExecutor, actorId: string): Promise<void> {
    if (!(await this.canSeeBank(tx, actorId)))
      throw new ForbiddenError('You may not change bank details.');
  }

  private async existing(tx: TenantExecutor, id: string): Promise<SupplierRecord> {
    const supplier = await this.repository.find(tx, id);
    if (!supplier) throw new NotFoundError('The supplier was not found.');
    return supplier;
  }

  private toDto(
    tx: TenantExecutor,
    s: SupplierRecord,
    canSeeBank: boolean,
    warnings?: unknown[],
  ): SupplierDto {
    return {
      id: s.id,
      partyId: s.partyId,
      displayName: s.displayName,
      legalName: s.legalName,
      taxId: s.taxId,
      email: s.email,
      phones: s.phones,
      addresses: s.addresses,
      paymentTermsDays: s.paymentTermsDays,
      leadTimeDays: s.leadTimeDays,
      status: s.status,
      bank: {
        configured: s.bankDetailsEncrypted !== null,
        bankName: s.bankName,
        accountLast4: s.bankAccountLast4,
      },
      ...(canSeeBank
        ? {
            bankDetails: s.bankDetailsEncrypted
              ? (JSON.parse(
                  this.cipher.decrypt(s.bankDetailsEncrypted, this.context(tx, s.id)),
                ) as BankDetails)
              : null,
          }
        : {}),
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      ...(warnings ? { warnings } : {}),
    };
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
      aggregate: { type: 'Supplier', id },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}
