import { z } from 'zod';

/** Closed lists: an audit row can only name a registered entity type and a known action. */
export const AUDIT_ENTITY_TYPES = [
  'branch',
  'role',
  'membership',
  'invitation',
  'access',
  'setting',
  'module',
  'sequence',
  'party',
  'customer',
  'supplier',
  'product',
  'category',
  'unit',
  'account',
  'account_mapping',
  'fiscal_year',
  'fiscal_period',
  'journal_entry',
  'tax_rate',
  'tax_rule',
  'payment_method',
] as const;
export const AUDIT_ACTIONS = [
  'created',
  'updated',
  'archived',
  'status_changed',
  'permissions_changed',
  'roles_changed',
  'branches_changed',
  'revoked',
  'accepted',
  'permission_denied',
  'mapped',
  'unmapped',
  'template_applied',
  'closed',
  'locked',
  'reopened',
  'posted',
  'reversed',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AuditQuery = z.strictObject({
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Cursor: the `id` of the last row of the previous page. */
  after: z.uuid().optional(),
});
export type AuditQuery = z.infer<typeof AuditQuery>;

export const AuditEventDto = z.object({
  id: z.uuid(),
  occurredAt: z.string(),
  actorType: z.enum(['user', 'system', 'automation', 'ai_approved']),
  actorId: z.uuid().nullable(),
  entityType: z.string(),
  entityId: z.uuid().nullable(),
  action: z.string(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
  requestId: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type AuditEventDto = z.infer<typeof AuditEventDto>;
