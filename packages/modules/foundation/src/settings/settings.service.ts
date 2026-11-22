import {
  DOCUMENT_TYPES,
  MODULE_NAMES,
  SETTINGS,
  SETTING_KEYS,
  SequenceConfig,
  SetModuleRequest,
  SetSettingRequest,
  isDocumentType,
  isSettingKey,
} from '@sme/contracts';
import type {
  DocumentType,
  ModuleDto,
  ModuleToggledPayload,
  SettingChangedPayload,
  SettingDto,
  SequenceDto,
} from '@sme/contracts';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  parseOrThrow,
  systemClock,
  uuidv7,
} from '@sme/kernel';
import type { Clock, OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuditService } from '../audit/audit.service.js';
import type { IdentityService } from '../identity/identity.service.js';
import { counterKey, formatDocumentNumber } from './numbering.js';
import type { SequenceRow, SettingsRepository } from './settings.repository.js';

const defaultSequence = (docType: DocumentType): Omit<SequenceRow, 'id' | 'docType'> => ({
  prefix: DOCUMENT_TYPES[docType],
  template: '{PREFIX}-{SEQ}',
  padding: 5,
  periodReset: 'never',
  branchScoped: false,
});

/** Settings, module activation and document numbering of one organisation. */
export class SettingsService {
  constructor(
    private readonly repository: SettingsRepository,
    private readonly outbox: OutboxWriter,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly clock: Clock = systemClock,
    private readonly newId: () => string = uuidv7,
  ) {}

  // --- settings ------------------------------------------------------------------------------------

  async listSettings(tx: TenantExecutor, actorId: string): Promise<SettingDto[]> {
    await this.identity.requirePermission(tx, actorId, 'settings.view');
    const stored = await this.repository.settings(tx);
    return SETTING_KEYS.map((key) => this.settingDto(key, stored));
  }

  async getSetting(tx: TenantExecutor, actorId: string, key: string): Promise<SettingDto> {
    await this.identity.requirePermission(tx, actorId, 'settings.view');
    return this.settingDto(this.knownKey(key), await this.repository.settings(tx));
  }

  async setSetting(
    tx: TenantExecutor,
    actorId: string,
    key: string,
    input: unknown,
  ): Promise<SettingDto> {
    const known = this.knownKey(key);
    await this.identity.requirePermission(tx, actorId, 'settings.manage');
    const body = parseOrThrow(SetSettingRequest, input);
    const value = parseOrThrow(SETTINGS[known].schema, body.value);
    const before = this.settingDto(known, await this.repository.settings(tx));
    await this.repository.setSetting(tx, known, value, actorId);
    const payload: SettingChangedPayload = { key: known };
    await this.emit(tx, 'SettingChanged', 'Setting', payload, actorId);
    await this.audit.record(tx, {
      entityType: 'setting',
      entityId: null,
      action: 'updated',
      before: { [known]: before.value },
      after: { [known]: value },
    });
    return { key: known, value, isDefault: false };
  }

  // --- modules -------------------------------------------------------------------------------------

  async listModules(tx: TenantExecutor, actorId: string): Promise<ModuleDto[]> {
    await this.identity.requirePermission(tx, actorId, 'settings.view');
    const stored = await this.repository.modules(tx);
    return MODULE_NAMES.map((module) => ({ module, enabled: stored.get(module) ?? false }));
  }

  async setModule(
    tx: TenantExecutor,
    actorId: string,
    module: string,
    input: unknown,
  ): Promise<ModuleDto> {
    if (!(MODULE_NAMES as readonly string[]).includes(module))
      throw new NotFoundError('The module was not found.');
    await this.identity.requirePermission(tx, actorId, 'settings.manage');
    const { enabled } = parseOrThrow(SetModuleRequest, input);
    const before = (await this.repository.modules(tx)).get(module) ?? false;
    if (before !== enabled) {
      await this.repository.setModule(tx, module, enabled, actorId);
      const payload: ModuleToggledPayload = { module, enabled };
      await this.emit(tx, 'ModuleToggled', 'Module', payload, actorId);
      await this.audit.record(tx, {
        entityType: 'module',
        entityId: null,
        action: 'updated',
        before: { [module]: before },
        after: { [module]: enabled },
      });
    }
    return { module, enabled };
  }

  /** Used by the module guard: the module must be switched on for the organisation. */
  async assertModuleEnabled(tx: TenantExecutor, module: string): Promise<void> {
    if (!(await this.repository.modules(tx)).get(module)) {
      throw new ForbiddenError(
        'This module is not enabled for your organisation.',
        'module_not_enabled',
      );
    }
  }

  // --- document numbering --------------------------------------------------------------------------

  async listSequences(tx: TenantExecutor, actorId: string): Promise<SequenceDto[]> {
    await this.identity.requirePermission(tx, actorId, 'settings.view');
    const stored = new Map((await this.repository.sequences(tx)).map((s) => [s.docType, s]));
    return (Object.keys(DOCUMENT_TYPES) as DocumentType[]).map((t) =>
      this.sequenceDto(t, stored.get(t)),
    );
  }

  async getSequence(tx: TenantExecutor, actorId: string, docType: string): Promise<SequenceDto> {
    await this.identity.requirePermission(tx, actorId, 'settings.view');
    const type = this.knownDocType(docType);
    return this.sequenceDto(type, await this.repository.sequence(tx, type));
  }

  async setSequence(
    tx: TenantExecutor,
    actorId: string,
    docType: string,
    input: unknown,
  ): Promise<SequenceDto> {
    const type = this.knownDocType(docType);
    await this.identity.requirePermission(tx, actorId, 'settings.manage');
    const config = parseOrThrow(SequenceConfig, input);
    const existing = await this.ensureSequence(tx, type);
    await this.repository.updateSequence(tx, type, config);
    await this.audit.record(tx, {
      entityType: 'sequence',
      entityId: existing.id,
      action: 'updated',
      before: { [type]: pick(existing) },
      after: { [type]: config },
    });
    return this.sequenceDto(type, await this.repository.sequence(tx, type));
  }

  /**
   * Issues the next number of a document type. The counter row stays locked until the caller's
   * transaction ends, so concurrent callers queue up, numbers have no gaps, and if the caller
   * rolls back the number is issued again. Callers must therefore allocate inside the transaction
   * that saves the document.
   */
  async next(
    tx: TenantExecutor,
    docType: DocumentType,
    options: { branchId?: string | null; date?: Date } = {},
  ): Promise<string> {
    if (!isDocumentType(docType)) throw new NotFoundError('Unknown document type.');
    const config = await this.ensureSequence(tx, docType);
    const date = options.date ?? this.clock.now();
    const branchId = options.branchId ?? null;
    let branchCode: string | undefined;
    if (config.branchScoped) {
      if (!branchId) {
        throw new ValidationError('This document type is numbered per branch.', [
          { path: 'branchId', code: 'branch_required', message: 'A branch is required.' },
        ]);
      }
      branchCode = await this.repository.branchCode(tx, branchId);
      if (!branchCode) throw new NotFoundError('The branch was not found.');
    }
    const sequence = await this.repository.allocate(
      tx,
      config.id,
      counterKey(config, branchId, date),
    );
    return formatDocumentNumber(config, { sequence, branchCode, date });
  }

  // --- internals -----------------------------------------------------------------------------------

  private async ensureSequence(tx: TenantExecutor, docType: DocumentType): Promise<SequenceRow> {
    return (
      (await this.repository.sequence(tx, docType)) ??
      this.repository.ensureSequence(tx, this.newId(), docType, defaultSequence(docType))
    );
  }

  private knownKey(key: string) {
    if (!isSettingKey(key)) throw new NotFoundError('The setting was not found.');
    return key;
  }

  private knownDocType(docType: string): DocumentType {
    if (!isDocumentType(docType)) throw new NotFoundError('The document type was not found.');
    return docType;
  }

  private settingDto(key: keyof typeof SETTINGS, stored: Map<string, unknown>): SettingDto {
    return stored.has(key)
      ? { key, value: stored.get(key), isDefault: false }
      : { key, value: SETTINGS[key].default, isDefault: true };
  }

  private sequenceDto(docType: DocumentType, row: SequenceRow | undefined): SequenceDto {
    const config = row ?? defaultSequence(docType);
    return {
      docType,
      prefix: config.prefix,
      template: config.template,
      padding: config.padding,
      periodReset: config.periodReset,
      branchScoped: config.branchScoped,
      example: formatDocumentNumber(config, {
        sequence: 1,
        branchCode: config.branchScoped ? 'BR' : null,
        date: this.clock.now(),
      }),
      isDefault: row === undefined,
    };
  }

  private async emit(
    tx: TenantExecutor,
    type: string,
    aggregate: string,
    payload: object,
    actorId: string,
  ): Promise<void> {
    await this.outbox.append(tx, {
      organizationId: tx.tenant.organizationId,
      type,
      aggregate: { type: aggregate, id: tx.tenant.organizationId },
      payload,
      actor: { type: 'user', id: actorId },
    });
  }
}

const pick = (c: SequenceRow) => ({
  prefix: c.prefix,
  template: c.template,
  padding: c.padding,
  periodReset: c.periodReset,
  branchScoped: c.branchScoped,
});
