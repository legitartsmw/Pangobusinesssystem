import type { Address, DuplicateWarning, ErrorDetail } from '@sme/contracts';
import { ConflictError, ValidationError, uuidv7 } from '@sme/kernel';
import type { TenantExecutor } from '@sme/kernel';
import { normaliseEmail, normalisePhone, normaliseTaxId } from './normalise.js';
import type { OrgDefaults, PartyRecord, PartyRepository } from './party.repository.js';

export interface PartyInput {
  displayName: string;
  legalName: string | null;
  taxId: string | null;
  email: string | null;
  phones: string[];
  addresses: Address[];
}

/**
 * The shared party master: normalisation, tax-id uniqueness and duplicate detection, used by every
 * role built on a party (customers now, suppliers next).
 */
export class PartyService {
  constructor(
    private readonly repository: PartyRepository,
    private readonly newId: () => string = uuidv7,
  ) {}

  orgDefaults(tx: TenantExecutor): Promise<OrgDefaults> {
    return this.repository.orgDefaults(tx);
  }

  /** Normalises the contact fields of a party, or throws one validation error listing every problem. */
  normalise(input: PartyInput, defaults: OrgDefaults): PartyInput {
    const problems: ErrorDetail[] = [];
    const fail = (path: string, code: string, message: string) =>
      problems.push({ path, code, message });

    let email = input.email === null || input.email === '' ? null : normaliseEmail(input.email);
    if (input.email && email === null)
      fail('email', 'invalid_email', 'Enter a valid email address.');
    let taxId = input.taxId === null || input.taxId === '' ? null : normaliseTaxId(input.taxId);
    if (input.taxId && taxId === null)
      fail('taxId', 'invalid_tax_id', 'The tax id has invalid characters.');
    const phones: string[] = [];
    input.phones.forEach((raw, i) => {
      const phone = normalisePhone(raw, defaults.callingCode);
      if (phone === null) {
        fail(
          `phones.${i}`,
          'invalid_phone',
          defaults.callingCode
            ? 'Enter a valid phone number.'
            : 'Enter the phone number in international format (+…).',
        );
      } else if (!phones.includes(phone)) phones.push(phone);
    });
    if (problems.length > 0) throw new ValidationError('One or more fields are invalid.', problems);
    email ??= null;
    taxId ??= null;
    return { ...input, email, taxId, phones };
  }

  async create(tx: TenantExecutor, input: PartyInput): Promise<PartyRecord> {
    await this.assertTaxIdFree(tx, input.taxId);
    const party: PartyRecord = { id: this.newId(), ...input };
    await this.repository.insert(tx, party);
    return party;
  }

  async update(tx: TenantExecutor, party: PartyRecord): Promise<void> {
    await this.assertTaxIdFree(tx, party.taxId, party.id);
    await this.repository.update(tx, party);
  }

  find(tx: TenantExecutor, id: string): Promise<PartyRecord | undefined> {
    return this.repository.find(tx, id);
  }

  /** Warnings (never errors) about other parties sharing the email or a phone number. */
  async duplicateWarnings(
    tx: TenantExecutor,
    party: { id: string; email: string | null; phones: string[] },
  ): Promise<DuplicateWarning[]> {
    const found = await this.repository.duplicates(tx, party);
    const warnings: DuplicateWarning[] = [];
    if (found.email.length > 0)
      warnings.push({ code: 'possible_duplicate', field: 'email', matches: found.email });
    if (found.phone.length > 0)
      warnings.push({ code: 'possible_duplicate', field: 'phone', matches: found.phone });
    return warnings;
  }

  private async assertTaxIdFree(
    tx: TenantExecutor,
    taxId: string | null,
    exceptId?: string,
  ): Promise<void> {
    if (!taxId) return;
    const existing = await this.repository.findByTaxId(tx, taxId, exceptId);
    if (existing) {
      throw new ConflictError('A party with this tax id already exists.', 'conflict', [
        {
          path: 'taxId',
          code: 'tax_id_exists',
          message: `This tax id belongs to party ${existing}; reuse that party instead of creating a new one.`,
        },
      ]);
    }
  }
}
