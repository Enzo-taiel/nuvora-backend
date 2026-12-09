import type { Pool, PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import { toIso, toNumber } from '../../lib/serialize.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface FeatureRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  price_monthly: string;
  is_active: boolean;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

export interface FeatureDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  priceMonthly: number;
  isActive: boolean;
  sortOrder: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface UpdateFeatureInput {
  name?: string;
  description?: string | null;
  priceMonthly?: number;
  isActive?: boolean;
  sortOrder?: number;
}

export function mapFeature(row: FeatureRow): FeatureDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    priceMonthly: toNumber(row.price_monthly),
    isActive: row.is_active,
    sortOrder: row.sort_order,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

export async function listFeatures(
  db: Queryable = pool,
  includeInactive = false
): Promise<FeatureRow[]> {
  const { rows } = await db.query<FeatureRow>(
    `SELECT *
     FROM features
     WHERE ($1::boolean = true OR is_active = true)
     ORDER BY sort_order, name`,
    [includeInactive]
  );
  return rows;
}

export async function getActiveFeaturesForTenant(
  tenantId: string,
  db: Queryable = pool
): Promise<FeatureRow[]> {
  const { rows } = await db.query<FeatureRow>(
    `SELECT DISTINCT f.*
     FROM features f
     JOIN contract_items ci ON ci.feature_id = f.id
     JOIN contracts c ON c.id = ci.contract_id
     WHERE c.tenant_id = $1
       AND c.status IN ('trial', 'active', 'past_due')
       AND ci.status = 'active'
       AND f.is_active = true
     ORDER BY f.sort_order, f.name`,
    [tenantId]
  );
  return rows;
}

export async function getActiveFeatureCodes(
  tenantId: string,
  db: Queryable = pool
): Promise<string[]> {
  const features = await getActiveFeaturesForTenant(tenantId, db);
  return features.map((feature) => feature.code);
}

export async function getFeatureByCode(
  code: string,
  db: Queryable = pool
): Promise<FeatureRow | null> {
  const { rows } = await db.query<FeatureRow>('SELECT * FROM features WHERE code = $1', [
    code
  ]);
  return rows[0] ?? null;
}

export async function updateFeature(
  id: string,
  input: UpdateFeatureInput,
  actorUserId: string,
  ip: string | null
): Promise<FeatureDto> {
  const { rows } = await pool.query<FeatureRow>(
    `UPDATE features
     SET name = COALESCE($2, name),
         description = CASE WHEN $3::boolean THEN $4 ELSE description END,
         price_monthly = COALESCE($5, price_monthly),
         is_active = COALESCE($6, is_active),
         sort_order = COALESCE($7, sort_order)
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.name ?? null,
      Object.prototype.hasOwnProperty.call(input, 'description'),
      input.description ?? null,
      input.priceMonthly ?? null,
      input.isActive ?? null,
      input.sortOrder ?? null
    ]
  );

  const updated = rows[0];
  if (!updated) throw AppError.notFound('Funcionalidad no encontrada');

  await recordAudit(pool, {
    actorUserId,
    tenantId: null,
    action: 'feature.updated',
    entity: 'feature',
    entityId: id,
    metadata: { changes: input },
    ip
  });

  return mapFeature(updated);
}
