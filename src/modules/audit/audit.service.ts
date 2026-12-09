import { pool } from '../../db/pool.js';
import { paginationMeta, paginationOffset, type PaginationMeta } from '../../lib/pagination.js';
import { toIso } from '../../lib/serialize.js';

export interface AuditRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  tenant_id: string | null;
  tenant_name: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  created_at: Date;
}

export interface AuditDto {
  id: number;
  actorUserId: string | null;
  actorEmail: string | null;
  tenantId: string | null;
  tenantName: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: string | null;
}

export interface ListAuditQuery {
  page: number;
  limit: number;
  tenantId?: string;
  action?: string;
  entity?: string;
  from?: string;
  to?: string;
}

export async function listAuditLogs(
  query: ListAuditQuery
): Promise<{ data: AuditDto[]; meta: PaginationMeta }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (query.tenantId) {
    values.push(query.tenantId);
    conditions.push(`a.tenant_id = $${values.length}`);
  }
  if (query.action) {
    values.push(`${query.action}%`);
    conditions.push(`a.action ILIKE $${values.length}`);
  }
  if (query.entity) {
    values.push(query.entity);
    conditions.push(`a.entity = $${values.length}`);
  }
  if (query.from) {
    values.push(query.from);
    conditions.push(`a.created_at >= $${values.length}::date`);
  }
  if (query.to) {
    values.push(query.to);
    conditions.push(`a.created_at < ($${values.length}::date + interval '1 day')`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const count = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM audit_logs a ${where}`,
    values
  );

  values.push(query.limit, paginationOffset(query.page, query.limit));
  const { rows } = await pool.query<AuditRow>(
    `SELECT
       a.id::text AS id,
       a.actor_user_id,
       u.email AS actor_email,
       a.tenant_id,
       t.name AS tenant_name,
       a.action,
       a.entity,
       a.entity_id,
       a.metadata,
       a.ip::text AS ip,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     LEFT JOIN tenants t ON t.id = a.tenant_id
     ${where}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values
  );

  return {
    data: rows.map((row) => ({
      id: Number(row.id),
      actorUserId: row.actor_user_id,
      actorEmail: row.actor_email,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      action: row.action,
      entity: row.entity,
      entityId: row.entity_id,
      metadata: row.metadata,
      ip: row.ip,
      createdAt: toIso(row.created_at)
    })),
    meta: paginationMeta(Number(count.rows[0]?.total ?? 0), query.page, query.limit)
  };
}
