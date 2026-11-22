import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '@sme/contracts';
import type { AuditAction, AuditEntityType, AuditEventDto, AuditQuery } from '@sme/contracts';
import { AuditQuery as AuditQuerySchema } from '@sme/contracts';
import { ForbiddenError, getRequestContext, parseOrThrow, uuidv7 } from '@sme/kernel';
import type { TenantExecutor } from '@sme/kernel';
import type { IdentityService } from '../identity/identity.service.js';
import { diffRecords } from './diff.js';
import type { AuditRecord } from './diff.js';

export interface AuditEntry {
  entityType: AuditEntityType;
  entityId: string | null;
  action: AuditAction;
  before?: AuditRecord | null;
  after?: AuditRecord | null;
  /** Defaults to the signed-in user of the transaction. */
  actor?: { type: 'user' | 'system' | 'automation' | 'ai_approved'; id: string | null };
}

interface Row {
  id: string;
  occurred_at: Date;
  actor_type: AuditEventDto['actorType'];
  actor_id: string | null;
  entity_type: string;
  entity_id: string | null;
  action: string;
  before: AuditRecord | null;
  after: AuditRecord | null;
  request_id: string | null;
  ip: string | null;
  user_agent: string | null;
}

/**
 * Records who changed what. `record` runs in the caller's tenant transaction, so the audit row
 * commits or rolls back together with the change it describes.
 */
export class AuditService {
  constructor(private readonly newId: () => string = uuidv7) {}

  async record(tx: TenantExecutor, entry: AuditEntry): Promise<void> {
    if (!(AUDIT_ENTITY_TYPES as readonly string[]).includes(entry.entityType)) {
      throw new Error(`Unregistered audit entity type: ${entry.entityType}`);
    }
    if (!(AUDIT_ACTIONS as readonly string[]).includes(entry.action)) {
      throw new Error(`Unknown audit action: ${entry.action}`);
    }
    const { before, after } = diffRecords(entry.before, entry.after);
    const actor = entry.actor ?? { type: 'user', id: tx.tenant.userId };
    const origin = getRequestContext();
    await tx.query(
      `INSERT INTO audit_events (id, organization_id, actor_type, actor_id, entity_type, entity_id,
                                 action, before, after, request_id, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        this.newId(),
        tx.tenant.organizationId,
        actor.type,
        actor.id,
        entry.entityType,
        entry.entityId,
        entry.action,
        before && JSON.stringify(before),
        after && JSON.stringify(after),
        tx.tenant.requestId,
        origin?.ip ?? null,
        origin?.userAgent?.slice(0, 300) ?? null,
      ],
    );
  }
}

/** Read side, kept apart so the identity service can depend on the write side only. */
export class AuditQueryService {
  constructor(private readonly identity: IdentityService) {}

  async list(tx: TenantExecutor, actorId: string, input: unknown): Promise<AuditEventDto[]> {
    const query: AuditQuery = parseOrThrow(AuditQuerySchema, input);
    if (!(await this.identity.permissionsOf(tx, actorId)).has('audit.read')) {
      throw new ForbiddenError();
    }
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (query.entityType) add('entity_type = ?', query.entityType);
    if (query.entityId) add('entity_id = ?', query.entityId);
    if (query.actorId) add('actor_id = ?', query.actorId);
    if (query.after) {
      add(
        '(occurred_at, id) < (SELECT occurred_at, id FROM audit_events WHERE id = ?)',
        query.after,
      );
    }
    params.push(query.limit);
    const rows = (
      await tx.query<Row>(
        `SELECT id, occurred_at, actor_type, actor_id, entity_type, entity_id, action, before,
                after, request_id, ip, user_agent
           FROM audit_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY occurred_at DESC, id DESC LIMIT $${params.length}`,
        params,
      )
    ).rows;
    return rows.map((r) => ({
      id: r.id,
      occurredAt: r.occurred_at.toISOString(),
      actorType: r.actor_type,
      actorId: r.actor_id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      action: r.action,
      before: r.before,
      after: r.after,
      requestId: r.request_id,
      ip: r.ip,
      userAgent: r.user_agent,
    }));
  }
}
