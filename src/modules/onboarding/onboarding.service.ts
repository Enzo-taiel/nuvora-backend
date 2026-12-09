import type { PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import { slugify } from '../../lib/slugify.js';
import { issueTokens, type SessionContext, type TokenPair } from '../auth/auth.service.js';
import { insertContract } from '../contracts/contracts.service.js';
import { listFeatures } from '../features/features.service.js';
import {
  getTenantDetail,
  type TenantDetailDto,
  type TenantRow
} from '../tenants/tenants.service.js';
import type { UserRow } from '../users/users.service.js';

export const TRIAL_DAYS = 30;

export interface CreateOwnTenantInput {
  userId: string;
  name: string;
  slug?: string;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  session: SessionContext;
}

export interface CreateOwnTenantResult {
  tenant: TenantDetailDto;
  tokens: TokenPair;
  trialEndsAt: string;
}

async function resolveSlug(
  client: PoolClient,
  requested: string,
  explicit: boolean
): Promise<string> {
  if (explicit) {
    const exists = await client.query('SELECT 1 FROM tenants WHERE slug = $1', [requested]);
    if (exists.rowCount && exists.rowCount > 0) {
      throw AppError.conflict(`Ya existe un comercio con el slug "${requested}"`);
    }
    return requested;
  }

  const base = requested.slice(0, 76) || 'comercio';
  for (let suffix = 1; suffix <= 50; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    const exists = await client.query('SELECT 1 FROM tenants WHERE slug = $1', [candidate]);
    if (!exists.rowCount) return candidate;
  }

  throw AppError.conflict('No pudimos generar un slug disponible para el comercio');
}

/**
 * Alta del comercio propio: crea el tenant, su configuración pública y un
 * contrato en período de prueba con todas las funcionalidades activas.
 * Devuelve tokens nuevos porque el JWT anterior no tenía tenant_id.
 */
export async function createOwnTenant(
  input: CreateOwnTenantInput
): Promise<CreateOwnTenantResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const current = await client.query<UserRow>(
      'SELECT * FROM users WHERE id = $1 FOR UPDATE',
      [input.userId]
    );
    const user = current.rows[0];
    if (!user) throw AppError.notFound('Usuario no encontrado');
    if (user.role !== 'owner') {
      throw AppError.forbidden('Solo el owner puede configurar el comercio');
    }
    if (user.status !== 'active') {
      throw AppError.forbidden('La cuenta no está activa');
    }
    if (user.tenant_id) {
      throw AppError.conflict('Ya configuraste tu negocio');
    }

    const requestedSlug = (input.slug ?? slugify(input.name)).trim().toLowerCase();
    const slug = await resolveSlug(client, requestedSlug, Boolean(input.slug));

    const { rows: tenantRows } = await client.query<TenantRow>(
      `INSERT INTO tenants
         (name, slug, email, phone, whatsapp, status, currency, timezone)
       VALUES ($1, $2, $3, $4, $5, 'active', 'ARS', 'America/Argentina/Buenos_Aires')
       RETURNING *`,
      [
        input.name,
        slug,
        input.email?.trim().toLowerCase() ?? null,
        input.phone ?? null,
        input.whatsapp ?? null
      ]
    );

    const tenant = tenantRows[0];
    if (!tenant) throw new Error('No se pudo crear el comercio');

    await client.query(
      `INSERT INTO storefront_settings (tenant_id, contact_email, contact_phone, whatsapp)
       VALUES ($1, $2, $3, $4)`,
      [tenant.id, input.email?.trim().toLowerCase() ?? null, input.phone ?? null, input.whatsapp ?? null]
    );

    const features = await listFeatures(client);
    if (features.length === 0) {
      throw new Error('No hay funcionalidades activas configuradas');
    }
    const featureCodes = features.map((feature) => feature.code);

    const trialEndsAt = new Date(
      Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();

    await insertContract(client, {
      tenantId: tenant.id,
      featureCodes,
      status: 'trial',
      trialEndsAt,
      setupFeeWaived: true,
      actorUserId: user.id,
      ip: input.session.ip
    });

    const updated = await client.query<UserRow>(
      'UPDATE users SET tenant_id = $2 WHERE id = $1 RETURNING *',
      [user.id, tenant.id]
    );
    const updatedUser = updated.rows[0];
    if (!updatedUser) throw new Error('No se pudo actualizar el usuario');

    // El token emitido en el registro no tenía comercio: lo invalidamos y
    // emitimos un par nuevo con el tenant ya asignado.
    await client.query(
      `UPDATE user_refresh_tokens
       SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id]
    );

    const tokens = await issueTokens(updatedUser, input.session, client);

    await recordAudit(client, {
      actorUserId: user.id,
      tenantId: tenant.id,
      action: 'tenant.created',
      entity: 'tenant',
      entityId: tenant.id,
      metadata: {
        source: 'self-service',
        featureCodes,
        trialEndsAt
      },
      ip: input.session.ip
    });

    await client.query('COMMIT');

    const detail = await getTenantDetail(tenant.id);
    if (!detail) throw new Error('No se pudo leer el comercio creado');

    return { tenant: detail, tokens, trialEndsAt };
  } catch (error) {
    await client.query('ROLLBACK');
    // Carrera entre dos altas simultáneas con el mismo slug.
    if ((error as { code?: string }).code === '23505') {
      throw AppError.conflict('Ya existe un comercio con ese slug');
    }
    throw error;
  } finally {
    client.release();
  }
}
