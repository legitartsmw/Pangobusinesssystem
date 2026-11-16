import {
  NewOrganization,
  OrganizationSettingsPatch,
  type OrganizationUpdatedPayload,
} from '@sme/contracts';
import { NotFoundError, ValidationError, VersionConflictError, parseOrThrow } from '@sme/kernel';
import type { EventActor } from '@sme/contracts';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import { diffSettings } from './organization.js';
import type { Organization, SettingKey } from './organization.js';
import type { OrganizationRepository } from './organization.repository.js';

export interface UpdateSettingsCommand {
  organizationId: string;
  /** The version the caller last saw (`If-Match`). */
  expectedVersion: number;
  /** Untrusted input: validated here. */
  patch: unknown;
  actor: EventActor;
}

/**
 * Application service for the tenant root. Every method runs in the caller's transaction, so the
 * row change and its event commit or roll back together (ADR-0004). There is no HTTP surface yet:
 * it needs the tenant context of P1-LN04 (see docs/leaf-nodes/PHASE_1_SPECS.md).
 */
export class OrganizationService {
  constructor(
    private readonly repository: OrganizationRepository,
    private readonly outbox: OutboxWriter,
  ) {}

  /**
   * Creates the organisation whose id is `tx.tenant.organizationId`: creating an organisation is
   * a tenant transaction for the organisation being created (generate the id first, then open
   * `tenantTransaction` with it). Country and currency must exist in the reference tables and be
   * active; currency and time zone default from the country. Emits no event: registration
   * (P1-LN02) owns `OrganizationRegistered`.
   */
  async create(tx: TenantExecutor, input: unknown): Promise<Organization> {
    const data = parseOrThrow(NewOrganization, input);

    const country = await this.repository.findCountry(tx, data.countryCode);
    if (!country?.active) {
      throw new ValidationError('The country is not supported.', [
        {
          path: 'countryCode',
          code: 'unknown_country',
          message: `Unknown country ${data.countryCode}`,
        },
      ]);
    }
    const currencyCode = data.functionalCurrency ?? country.defaultCurrencyCode;
    const currency = await this.repository.findCurrency(tx, currencyCode);
    if (!currency?.active) {
      throw new ValidationError('The currency is not supported.', [
        {
          path: 'functionalCurrency',
          code: 'unknown_currency',
          message: `Unknown currency ${currencyCode}`,
        },
      ]);
    }

    return this.repository.insert(tx, {
      id: tx.tenant.organizationId,
      name: data.name,
      legalName: data.legalName,
      countryCode: country.code,
      functionalCurrency: currency.code,
      timezone: data.timezone ?? country.defaultTimezone,
      fiscalYearStartMonth: data.fiscalYearStartMonth,
    });
  }

  async get(tx: TenantExecutor, organizationId: string): Promise<Organization> {
    const organization = await this.repository.findById(tx, organizationId);
    if (!organization) throw new NotFoundError('The organization was not found.');
    return organization;
  }

  /**
   * Changes the mutable settings with optimistic concurrency. A patch that changes nothing
   * returns the organisation untouched: no version bump and no event.
   */
  async updateSettings(tx: TenantExecutor, command: UpdateSettingsCommand): Promise<Organization> {
    const patch = parseOrThrow(OrganizationSettingsPatch, command.patch);
    // Another tenant's id is indistinguishable from a missing one (404, never 403).
    if (command.organizationId !== tx.tenant.organizationId) {
      throw new NotFoundError('The organization was not found.');
    }
    const current = await this.get(tx, command.organizationId);

    if (current.version !== command.expectedVersion) throw new VersionConflictError();

    const changes = diffSettings(current, patch);
    const keys = Object.keys(changes) as SettingKey[];
    if (keys.length === 0) return current;

    const values: Partial<Record<SettingKey, string | number>> = {};
    for (const key of keys) values[key] = patch[key] as string | number;

    const updated = await this.repository.updateSettings(
      tx,
      current.id,
      command.expectedVersion,
      values,
    );
    // A concurrent writer won the race between our read and our write.
    if (!updated) throw new VersionConflictError();

    const payload: OrganizationUpdatedPayload = { changes };
    await this.outbox.append(tx, {
      organizationId: updated.id,
      type: 'OrganizationUpdated',
      aggregate: { type: 'Organization', id: updated.id },
      payload,
      actor: command.actor,
    });
    return updated;
  }
}
