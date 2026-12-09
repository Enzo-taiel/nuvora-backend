import type { Pool, PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import {
  calculateContractPricing,
  calculateItemDiscounts,
  centsToAmount,
  monthlyTotalFromItems,
  toCents,
  type PricedFeature
} from '../../lib/pricing.js';
import { toDateOnly, toIso, toNumber } from '../../lib/serialize.js';
import { listFeatures } from '../features/features.service.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export const CONTRACT_STATUSES = [
  'draft',
  'trial',
  'active',
  'past_due',
  'suspended',
  'cancelled'
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const LIVE_STATUSES: ContractStatus[] = ['trial', 'active', 'past_due'];

export interface ContractRow {
  id: string;
  tenant_id: string;
  contract_number: string;
  status: ContractStatus;
  started_at: Date | null;
  ended_at: Date | null;
  trial_ends_at: Date | null;
  setup_fee: string;
  setup_fee_waived: boolean;
  setup_fee_paid_at: Date | null;
  billing_cycle: 'monthly' | 'yearly';
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ContractItemRow {
  id: string;
  contract_id: string;
  feature_id: string;
  price_monthly: string;
  discount_pct: string;
  status: 'active' | 'cancelled';
  started_at: Date | null;
  ended_at: Date | null;
  created_at: Date;
  updated_at: Date;
  feature_code?: string;
  feature_name?: string;
}

export interface ContractItemDto {
  id: string;
  featureId: string;
  code: string;
  name: string;
  priceMonthly: number;
  discountPct: number;
  finalPrice: number;
  status: 'active' | 'cancelled';
  startedAt: string | null;
  endedAt: string | null;
}

export interface ContractDto {
  id: string;
  tenantId: string;
  contractNumber: string;
  status: ContractStatus;
  startedAt: string | null;
  endedAt: string | null;
  trialEndsAt: string | null;
  setupFee: number;
  setupFeeWaived: boolean;
  setupFeePaidAt: string | null;
  billingCycle: 'monthly' | 'yearly';
  notes: string | null;
  monthlyTotal: number;
  items: ContractItemDto[];
  createdAt: string | null;
  updatedAt: string | null;
}

export function mapContractItem(row: ContractItemRow): ContractItemDto {
  const base = toNumber(row.price_monthly);
  const discount = toNumber(row.discount_pct);
  return {
    id: row.id,
    featureId: row.feature_id,
    code: row.feature_code ?? '',
    name: row.feature_name ?? '',
    priceMonthly: base,
    discountPct: discount,
    finalPrice: Number(centsToAmount(Math.round((toCents(base) * (100 - discount)) / 100))),
    status: row.status,
    startedAt: toDateOnly(row.started_at),
    endedAt: toDateOnly(row.ended_at)
  };
}

export function mapContract(row: ContractRow, items: ContractItemRow[]): ContractDto {
  const activeItems = items.filter((item) => item.status === 'active');
  return {
    id: row.id,
    tenantId: row.tenant_id,
    contractNumber: row.contract_number,
    status: row.status,
    startedAt: toDateOnly(row.started_at),
    endedAt: toDateOnly(row.ended_at),
    trialEndsAt: toIso(row.trial_ends_at),
    setupFee: toNumber(row.setup_fee),
    setupFeeWaived: row.setup_fee_waived,
    setupFeePaidAt: toIso(row.setup_fee_paid_at),
    billingCycle: row.billing_cycle,
    notes: row.notes,
    monthlyTotal: toNumber(
      monthlyTotalFromItems(
        activeItems.map((item) => ({
          priceMonthly: item.price_monthly,
          discountPct: item.discount_pct
        }))
      )
    ),
    items: items.map(mapContractItem),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

export async function getContractItems(
  contractId: string,
  db: Queryable = pool
): Promise<ContractItemRow[]> {
  const { rows } = await db.query<ContractItemRow>(
    `SELECT ci.*, f.code AS feature_code, f.name AS feature_name
     FROM contract_items ci
     JOIN features f ON f.id = ci.feature_id
     WHERE ci.contract_id = $1
     ORDER BY f.sort_order, f.name`,
    [contractId]
  );
  return rows;
}

export async function getContractById(
  id: string,
  db: Queryable = pool
): Promise<ContractDto | null> {
  const { rows } = await db.query<ContractRow>('SELECT * FROM contracts WHERE id = $1', [id]);
  const contract = rows[0];
  if (!contract) return null;
  return mapContract(contract, await getContractItems(id, db));
}

export async function getLiveContractForTenant(
  tenantId: string,
  db: Queryable = pool
): Promise<ContractDto | null> {
  const { rows } = await db.query<ContractRow>(
    `SELECT * FROM contracts
     WHERE tenant_id = $1
       AND status IN ('trial', 'active', 'past_due')
     ORDER BY created_at DESC
     LIMIT 1`,
    [tenantId]
  );
  const contract = rows[0];
  if (!contract) return null;
  return mapContract(contract, await getContractItems(contract.id, db));
}

export async function listContractsForTenant(
  tenantId: string,
  db: Queryable = pool
): Promise<ContractDto[]> {
  const { rows } = await db.query<ContractRow>(
    `SELECT * FROM contracts
     WHERE tenant_id = $1
     ORDER BY created_at DESC`,
    [tenantId]
  );

  return Promise.all(
    rows.map(async (contract) =>
      mapContract(contract, await getContractItems(contract.id, db))
    )
  );
}

export interface CreateContractInput {
  tenantId: string;
  featureCodes: string[];
  status?: ContractStatus;
  startedAt?: string | null;
  trialEndsAt?: string | null;
  setupFeeWaived?: boolean;
  notes?: string | null;
  actorUserId: string;
  ip: string | null;
}

/**
 * Inserta el contrato y sus ítems dentro de una transacción ya abierta.
 * Devuelve el id del contrato para que el llamador pueda seguir operando.
 */
export async function insertContract(
  client: PoolClient,
  input: CreateContractInput
): Promise<string> {
  const features = await resolveFeatures(input.featureCodes, client);
  const pricing = calculateContractPricing(features, {
    setupFeeWaived: input.setupFeeWaived
  });
  const startedAt = input.startedAt ?? new Date().toISOString().slice(0, 10);

  const { rows } = await client.query<ContractRow>(
    `INSERT INTO contracts
       (tenant_id, status, started_at, trial_ends_at, setup_fee, setup_fee_waived, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      input.tenantId,
      input.status ?? 'active',
      startedAt,
      input.trialEndsAt ?? null,
      pricing.setupFee,
      input.setupFeeWaived ?? false,
      input.notes ?? null
    ]
  );

  const contract = rows[0];
  if (!contract) throw new Error('No se pudo crear el contrato');

  for (const item of pricing.items) {
    await client.query(
      `INSERT INTO contract_items
         (contract_id, feature_id, price_monthly, discount_pct, started_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [contract.id, item.featureId, item.priceMonthly, item.discountPct, startedAt]
    );
  }

  await recordAudit(client, {
    actorUserId: input.actorUserId,
    tenantId: input.tenantId,
    action: 'contract.created',
    entity: 'contract',
    entityId: contract.id,
    metadata: {
      featureCodes: input.featureCodes,
      monthlyTotal: pricing.monthlyTotal,
      setupFee: pricing.setupFeeDue
    },
    ip: input.ip
  });

  return contract.id;
}

export async function createContract(
  input: CreateContractInput,
  db: Pool = pool
): Promise<ContractDto> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const contractId = await insertContract(client, input);
    await client.query('COMMIT');

    const created = await getContractById(contractId);
    if (!created) throw new Error('No se pudo leer el contrato creado');
    return created;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function resolveFeatures(
  codes: string[],
  db: Queryable
): Promise<PricedFeature[]> {
  const uniqueCodes = [...new Set(codes.map((code) => code.trim().toLowerCase()))];
  if (uniqueCodes.length === 0) {
    throw AppError.badRequest('El contrato necesita al menos una funcionalidad');
  }

  const all = await listFeatures(db, true);
  const byCode = new Map(all.map((feature) => [feature.code, feature]));

  return uniqueCodes.map((code) => {
    const feature = byCode.get(code);
    if (!feature) throw AppError.badRequest(`Funcionalidad desconocida: ${code}`);
    if (!feature.is_active) {
      throw AppError.badRequest(`La funcionalidad ${code} está desactivada`);
    }
    return {
      id: feature.id,
      code: feature.code,
      priceMonthly: feature.price_monthly
    };
  });
}

export interface UpdateContractInput {
  status?: ContractStatus;
  startedAt?: string | null;
  endedAt?: string | null;
  setupFeeWaived?: boolean;
  setupFeePaid?: boolean;
  notes?: string | null;
  featureCodes?: string[];
}

export async function updateContract(
  id: string,
  input: UpdateContractInput,
  actorUserId: string,
  ip: string | null
): Promise<ContractDto> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const current = await client.query<ContractRow>(
      'SELECT * FROM contracts WHERE id = $1 FOR UPDATE',
      [id]
    );
    const contract = current.rows[0];
    if (!contract) throw AppError.notFound('Contrato no encontrado');

    if (input.featureCodes) {
      await replaceContractFeatures(client, contract, input.featureCodes);
    }

    const { rows } = await client.query<ContractRow>(
      `UPDATE contracts
       SET status = COALESCE($2, status),
           started_at = CASE WHEN $3::boolean THEN $4 ELSE started_at END,
           ended_at = CASE WHEN $5::boolean THEN $6 ELSE ended_at END,
           setup_fee_waived = COALESCE($7, setup_fee_waived),
           setup_fee_paid_at = CASE
             WHEN $8::boolean = true THEN COALESCE(setup_fee_paid_at, now())
             WHEN $8::boolean = false THEN NULL
             ELSE setup_fee_paid_at
           END,
           notes = CASE WHEN $9::boolean THEN $10 ELSE notes END
       WHERE id = $1
       RETURNING *`,
      [
        id,
        input.status ?? null,
        Object.prototype.hasOwnProperty.call(input, 'startedAt'),
        input.startedAt ?? null,
        Object.prototype.hasOwnProperty.call(input, 'endedAt'),
        input.endedAt ?? null,
        input.setupFeeWaived ?? null,
        Object.prototype.hasOwnProperty.call(input, 'setupFeePaid')
          ? (input.setupFeePaid as boolean)
          : null,
        Object.prototype.hasOwnProperty.call(input, 'notes'),
        input.notes ?? null
      ]
    );

    const updated = rows[0];
    if (!updated) throw AppError.notFound('Contrato no encontrado');

    if (input.status === 'cancelled' && !updated.ended_at) {
      await client.query('UPDATE contracts SET ended_at = CURRENT_DATE WHERE id = $1', [id]);
    }

    await recordAudit(client, {
      actorUserId,
      tenantId: updated.tenant_id,
      action: 'contract.updated',
      entity: 'contract',
      entityId: id,
      metadata: { changes: input },
      ip
    });

    await client.query('COMMIT');

    const result = await getContractById(id);
    if (!result) throw AppError.notFound('Contrato no encontrado');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function replaceContractFeatures(
  client: PoolClient,
  contract: ContractRow,
  codes: string[]
): Promise<void> {
  const features = await resolveFeatures(codes, client);
  const pricing = calculateContractPricing(features);

  const existing = await client.query<ContractItemRow>(
    `SELECT * FROM contract_items WHERE contract_id = $1 AND status = 'active'`,
    [contract.id]
  );
  const existingByFeature = new Map(existing.rows.map((row) => [row.feature_id, row]));
  const newFeatureIds = new Set(features.map((feature) => feature.id));

  // Cancela ítems que ya no se contratan.
  for (const row of existing.rows) {
    if (!newFeatureIds.has(row.feature_id)) {
      await client.query(
        `UPDATE contract_items
         SET status = 'cancelled', ended_at = CURRENT_DATE, discount_pct = 0
         WHERE id = $1`,
        [row.id]
      );
    }
  }

  // Inserta los nuevos y actualiza precios/descuentos de los existentes.
  const activeItems: { id: string; priceMonthly: string | number }[] = [];
  for (const item of pricing.items) {
    const current = existingByFeature.get(item.featureId);
    if (current) {
      activeItems.push({ id: current.id, priceMonthly: item.priceMonthly });
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO contract_items
           (contract_id, feature_id, price_monthly, discount_pct, started_at)
         VALUES ($1, $2, $3, 0, CURRENT_DATE)
         RETURNING id`,
        [contract.id, item.featureId, item.priceMonthly]
      );
      const row = inserted.rows[0];
      if (row) activeItems.push({ id: row.id, priceMonthly: item.priceMonthly });
    }
  }

  const discounts = calculateItemDiscounts(activeItems);
  for (const item of activeItems) {
    await client.query(
      `UPDATE contract_items
       SET price_monthly = $2, discount_pct = $3
       WHERE id = $1`,
      [item.id, item.priceMonthly, discounts.get(item.id) ?? '0.00']
    );
  }

  await client.query('UPDATE contracts SET setup_fee = $2 WHERE id = $1', [
    contract.id,
    pricing.setupFee
  ]);
}

export async function markSetupFeePaid(
  id: string,
  paid: boolean,
  actorUserId: string,
  ip: string | null
): Promise<ContractDto> {
  return updateContract(id, { setupFeePaid: paid }, actorUserId, ip);
}

export interface ExpireTrialsResult {
  expired: number;
}

/**
 * Cierra los períodos de prueba vencidos: el contrato pasa de 'trial' a
 * 'active' y comienza el ciclo de facturación mensual.
 *
 * Pensado para ejecutarse con cron/systemd (ver docs/DESPLIEGUE.md).
 */
export async function expireTrials(now: Date = new Date()): Promise<ExpireTrialsResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<{ id: string; tenant_id: string }>(
      `UPDATE contracts
       SET status = 'active', updated_at = now()
       WHERE status = 'trial'
         AND trial_ends_at IS NOT NULL
         AND trial_ends_at <= $1
       RETURNING id, tenant_id`,
      [now]
    );

    for (const row of rows) {
      await recordAudit(client, {
        actorUserId: null,
        tenantId: row.tenant_id,
        action: 'contract.trial_expired',
        entity: 'contract',
        entityId: row.id,
        metadata: { status: 'active' }
      });
    }

    await client.query('COMMIT');
    return { expired: rows.length };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
