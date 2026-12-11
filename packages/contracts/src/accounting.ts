import { z } from 'zod';

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export const AccountType = z.enum(ACCOUNT_TYPES);
export type AccountType = z.infer<typeof AccountType>;

/**
 * Account roles: what modules ask for instead of a hardcoded account code (ADR-0005). Which
 * account plays each role is per-organisation data (`account_mappings`).
 */
export const ACCOUNT_ROLES = {
  cash: { types: ['asset'], scopable: false, label: 'Cash on hand' },
  bank: { types: ['asset'], scopable: false, label: 'Bank' },
  mobile_money: { types: ['asset'], scopable: false, label: 'Mobile money' },
  accounts_receivable: { types: ['asset'], scopable: false, label: 'Accounts receivable' },
  inventory: { types: ['asset'], scopable: true, label: 'Inventory' },
  vat_input: { types: ['asset'], scopable: false, label: 'Tax paid on purchases' },
  accounts_payable: { types: ['liability'], scopable: false, label: 'Accounts payable' },
  vat_output: { types: ['liability'], scopable: false, label: 'Tax collected on sales' },
  customer_deposits: { types: ['liability'], scopable: false, label: 'Customer deposits' },
  retained_earnings: { types: ['equity'], scopable: false, label: 'Retained earnings' },
  sales_revenue: { types: ['income'], scopable: true, label: 'Sales revenue' },
  other_income: { types: ['income'], scopable: false, label: 'Other income' },
  inventory_gain: { types: ['income'], scopable: false, label: 'Stock gains' },
  cogs: { types: ['expense'], scopable: true, label: 'Cost of goods sold' },
  inventory_loss: { types: ['expense'], scopable: false, label: 'Stock losses and write-offs' },
  rounding: { types: ['income', 'expense'], scopable: false, label: 'Rounding differences' },
} as const satisfies Record<
  string,
  { types: readonly AccountType[]; scopable: boolean; label: string }
>;
export type AccountRole = keyof typeof ACCOUNT_ROLES;
export const ACCOUNT_ROLE_CODES = Object.keys(ACCOUNT_ROLES) as [AccountRole, ...AccountRole[]];
export const AccountRoleCode = z.enum(ACCOUNT_ROLE_CODES);

const Code = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/, 'Use letters, digits, dots and hyphens (max 20).');
const Name = z.string().trim().min(1).max(120);

export const NewAccount = z.strictObject({
  code: Code,
  name: Name,
  type: AccountType,
  parentId: z.uuid().nullable().default(null),
  isPostable: z.boolean().default(true),
  isControl: z.boolean().default(false),
});
export type NewAccount = z.infer<typeof NewAccount>;

/** The type never changes after creation: it would silently flip the meaning of every balance. */
export const AccountPatch = z
  .strictObject({
    code: Code,
    name: Name,
    parentId: z.uuid().nullable(),
    isPostable: z.boolean(),
    isControl: z.boolean(),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Nothing to change.' });
export type AccountPatch = z.infer<typeof AccountPatch>;

export const AccountQuery = z.strictObject({
  type: AccountType.optional(),
  status: z.enum(['active', 'archived']).optional(),
  q: z.string().trim().max(80).optional(),
});
export type AccountQuery = z.infer<typeof AccountQuery>;

export const AccountDto = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: AccountType,
  normalSide: z.enum(['debit', 'credit']),
  parentId: z.uuid().nullable(),
  isPostable: z.boolean(),
  isControl: z.boolean(),
  status: z.enum(['active', 'archived']),
});
export type AccountDto = z.infer<typeof AccountDto>;

export const SetRoleMapping = z.strictObject({
  accountId: z.uuid(),
  branchId: z.uuid().nullable().default(null),
  categoryId: z.uuid().nullable().default(null),
});
export type SetRoleMapping = z.infer<typeof SetRoleMapping>;

export const RoleScopeQuery = z.strictObject({
  branchId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
});
export type RoleScopeQuery = z.infer<typeof RoleScopeQuery>;

export const RoleMappingDto = z.object({
  role: AccountRoleCode,
  accountId: z.uuid(),
  branchId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
});
export type RoleMappingDto = z.infer<typeof RoleMappingDto>;

export const AccountRoleDto = z.object({
  role: AccountRoleCode,
  label: z.string(),
  allowedTypes: z.array(AccountType),
  scopable: z.boolean(),
  mappings: z.array(RoleMappingDto),
});
export type AccountRoleDto = z.infer<typeof AccountRoleDto>;

export const ChartTemplateDto = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  accountCount: z.number().int(),
});
export type ChartTemplateDto = z.infer<typeof ChartTemplateDto>;

export const AccountCreatedPayload = z.object({ accountId: z.uuid(), code: z.string() });
export const AccountUpdatedPayload = z.object({
  accountId: z.uuid(),
  changed: z.array(z.string()),
});
export const AccountArchivedPayload = z.object({ accountId: z.uuid() });
export const AccountRoleMappedPayload = z.object({
  role: AccountRoleCode,
  accountId: z.uuid().nullable(),
});
export const ChartTemplateAppliedPayload = z.object({
  templateId: z.string(),
  accounts: z.number().int(),
});
