import type { Pool, PoolClient } from 'pg';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface AuditInput {
  actorUserId: string | null;
  tenantId: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

export async function recordAudit(db: Queryable, input: AuditInput): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs
       (actor_user_id, tenant_id, action, entity, entity_id, metadata, ip)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      input.actorUserId,
      input.tenantId,
      input.action,
      input.entity,
      input.entityId ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.ip ?? null
    ]
  );
}
