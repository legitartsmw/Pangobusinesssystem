import { z } from 'zod';

const code = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,9}$/, 'Use 1-10 letters, digits or dashes.'));
const name = z.string().trim().min(1).max(80);
const address = z.string().trim().max(200);

export const NewBranch = z.strictObject({
  code,
  name,
  address: address.default(''),
});
export type NewBranch = z.input<typeof NewBranch>;

/** `isHeadOffice: true` moves the head-office flag to this branch; it can never be set to false. */
export const BranchPatch = z
  .strictObject({
    code: code.optional(),
    name: name.optional(),
    address: address.optional(),
    isHeadOffice: z.literal(true).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Nothing to change.' });
export type BranchPatch = z.infer<typeof BranchPatch>;

export const BranchDto = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  address: z.string(),
  isHeadOffice: z.boolean(),
  status: z.enum(['active', 'archived']),
});
export type BranchDto = z.infer<typeof BranchDto>;

export const SetMemberBranches = z.strictObject({ branchIds: z.array(z.uuid()).max(100) });
export type SetMemberBranches = z.infer<typeof SetMemberBranches>;

export const BranchCreatedPayload = z.object({
  branchId: z.uuid(),
  code: z.string(),
  name: z.string(),
  isHeadOffice: z.boolean(),
});
export type BranchCreatedPayload = z.infer<typeof BranchCreatedPayload>;

export const BranchUpdatedPayload = z.object({
  branchId: z.uuid(),
  changed: z.array(z.enum(['code', 'name', 'address', 'isHeadOffice'])),
});
export type BranchUpdatedPayload = z.infer<typeof BranchUpdatedPayload>;

export const MembershipBranchesChangedPayload = z.object({
  membershipId: z.uuid(),
  added: z.array(z.uuid()),
  removed: z.array(z.uuid()),
});
export type MembershipBranchesChangedPayload = z.infer<typeof MembershipBranchesChangedPayload>;

export const BranchArchivedPayload = z.object({ branchId: z.uuid(), code: z.string() });
export type BranchArchivedPayload = z.infer<typeof BranchArchivedPayload>;
