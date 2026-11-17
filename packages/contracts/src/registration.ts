import { z } from 'zod';
import { Email } from './auth.js';
import { NewOrganization } from './organization.js';

/** Public self-service registration of an organisation and its first Owner. */
export const RegisterOrganizationRequest = z.strictObject({
  organization: NewOrganization,
  owner: z.strictObject({ email: Email, password: z.string().max(1024) }),
  acceptTerms: z.literal(true, { error: 'The terms must be accepted.' }),
});
export type RegisterOrganizationRequest = z.input<typeof RegisterOrganizationRequest>;

/**
 * Identical whether or not the owner's e-mail already had an account, so the endpoint cannot be
 * used to discover registered addresses. The owner signs in to see the outcome.
 */
export const RegistrationReceived = z.object({ status: z.literal('registration_received') });
export type RegistrationReceived = z.infer<typeof RegistrationReceived>;

export const OrganizationRegisteredPayload = z.object({
  organizationId: z.uuid(),
  ownerUserId: z.uuid(),
  country: z.string(),
  currency: z.string(),
});
export type OrganizationRegisteredPayload = z.infer<typeof OrganizationRegisteredPayload>;
