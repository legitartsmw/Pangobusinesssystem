import type { UnitService } from '../catalogue/unit.service.js';
import type { BranchService } from '../branch/branch.service.js';
import { RegisterOrganizationRequest } from '@sme/contracts';
import type { OrganizationRegisteredPayload } from '@sme/contracts';
import { ConflictError, parseOrThrow, uuidv7 } from '@sme/kernel';
import type { OutboxWriter, TenantExecutor } from '@sme/kernel';
import type { AuthService } from '../auth/auth.service.js';
import type { IdentityService } from '../identity/identity.service.js';
import type { OrganizationService } from '../organization/organization.service.js';

export type AsOrganization = <T>(
  organizationId: string,
  fn: (tx: TenantExecutor) => Promise<T>,
) => Promise<T>;

/**
 * Self-service onboarding: owner account, organisation (country/currency defaults come from data),
 * system roles, Owner membership and the `OrganizationRegistered` event, all in the caller's one
 * transaction, so a failure anywhere leaves nothing behind.
 */
export class RegistrationService {
  constructor(
    private readonly organizations: OrganizationService,
    private readonly identity: IdentityService,
    private readonly auth: AuthService,
    private readonly outbox: OutboxWriter,
    private readonly branches: BranchService,
    private readonly units: UnitService,
    private readonly newId: () => string = uuidv7,
  ) {}

  /**
   * Returns `registered: false` (and creates nothing) when the e-mail already has an account; the
   * HTTP layer answers both cases identically so addresses cannot be enumerated.
   */
  async register(
    tx: TenantExecutor,
    input: unknown,
    asOrganization: AsOrganization,
  ): Promise<{ registered: boolean; organizationId?: string }> {
    const data = parseOrThrow(RegisterOrganizationRequest, input);

    let userId: string;
    try {
      userId = (await this.auth.createUser(tx, data.owner)).id;
    } catch (error) {
      if (error instanceof ConflictError) return { registered: false };
      throw error;
    }

    const organizationId = this.newId();
    await asOrganization(organizationId, async (orgTx) => {
      const organization = await this.organizations.create(orgTx, data.organization);
      const membershipId = await this.identity.bootstrapOwner(orgTx, userId);
      await this.branches.bootstrapHeadOffice(orgTx, userId, membershipId);
      await this.units.seedDefaults(orgTx);
      const payload: OrganizationRegisteredPayload = {
        organizationId,
        ownerUserId: userId,
        country: organization.countryCode,
        currency: organization.functionalCurrency,
      };
      await this.outbox.append(orgTx, {
        organizationId,
        type: 'OrganizationRegistered',
        aggregate: { type: 'Organization', id: organizationId },
        payload,
        actor: { type: 'user', id: userId },
      });
    });
    return { registered: true, organizationId };
  }
}
