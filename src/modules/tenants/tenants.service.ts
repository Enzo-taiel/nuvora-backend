import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import { paginationOffset, type PaginationMeta, paginationMeta } from '../../lib/pagination.js';
import { toIso, toNumber } from '../../lib/serialize.js';
import { slugify } from '../../lib/slugify.js';
import { insertContract } from '../contracts/contracts.service.js';
import { createInvitedUser } from '../users/users.service.js';
import type { TenantUserRole } from '../users/user.types.js';

export const TENANT_STATUSES = ['active', 'suspended', 'cancelled'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  tax_id: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  status: TenantStatus;
  currency: string;
  timezone: string;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface TenantListRow extends TenantRow {
  contract_id: string | null;
  contract_number: string | null;
  contract_status: string | null;
  contract_trial_ends_at: Date | null;
  monthly_total: string | null;
  feature_codes: string[] | null;
  users_count: string;
  primary_domain: string | null;
}

export interface TenantSummaryDto {
  id: string;
  name: string;
  slug: string;
  taxId: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  status: TenantStatus;
  currency: string;
  timezone: string;
  notes: string | null;
  primaryDomain: string | null;
  contract: {
    id: string;
    contractNumber: string;
    status: string;
    trialEndsAt: string | null;
  } | null;
  monthlyTotal: number;
  features: string[];
  usersCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface TenantDetailDto extends TenantSummaryDto {
  domains: DomainDto[];
  settings: StorefrontSettingsDto | null;
  contractsCount: number;
}

export interface DomainDto {
  id: string;
  hostname: string;
  isPrimary: boolean;
  status: 'active' | 'disabled';
  notes: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface StorefrontSettingsDto {
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  heroTitle: string | null;
  heroSubtitle: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  instagramUrl: string | null;
  whatsapp: string | null;
  policies: string | null;
  theme: Record<string, unknown>;
  updatedAt: string | null;
}

export function mapTenantSummary(row: TenantListRow): TenantSummaryDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    taxId: row.tax_id,
    email: row.email,
    phone: row.phone,
    whatsapp: row.whatsapp,
    status: row.status,
    currency: row.currency,
    timezone: row.timezone,
    notes: row.notes,
    primaryDomain: row.primary_domain,
    contract:
      row.contract_id && row.contract_number && row.contract_status
        ? {
            id: row.contract_id,
            contractNumber: row.contract_number,
            status: row.contract_status,
            trialEndsAt: toIso(row.contract_trial_ends_at)
          }
        : null,
    monthlyTotal: toNumber(row.monthly_total),
    features: row.feature_codes ?? [],
    usersCount: Number(row.users_count ?? 0),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

const TENANT_LIST_SELECT = `
  SELECT t.*,
    c.id AS contract_id,
    c.contract_number,
    c.status AS contract_status,
    c.trial_ends_at AS contract_trial_ends_at,
    (
      SELECT COALESCE(SUM(ROUND(ci.price_monthly * (100 - ci.discount_pct) / 100, 2)), 0)
      FROM contract_items ci
      WHERE ci.contract_id = c.id AND ci.status = 'active'
    ) AS monthly_total,
    (
      SELECT array_agg(f.code ORDER BY f.sort_order)
      FROM contract_items ci
      JOIN features f ON f.id = ci.feature_id
      WHERE ci.contract_id = c.id AND ci.status = 'active'
    ) AS feature_codes,
    (SELECT count(*) FROM users u WHERE u.tenant_id = t.id) AS users_count,
    (
      SELECT d.hostname FROM tenant_domains d
      WHERE d.tenant_id = t.id AND d.is_primary AND d.status = 'active'
      LIMIT 1
    ) AS primary_domain
  FROM tenants t
  LEFT JOIN LATERAL (
    SELECT * FROM contracts c2
    WHERE c2.tenant_id = t.id
      AND c2.status IN ('trial', 'active', 'past_due')
    ORDER BY c2.created_at DESC
    LIMIT 1
  ) c ON true
`;

export interface ListTenantsQuery {
  page: number;
  limit: number;
  search?: string;
  status?: TenantStatus;
}

export async function listTenants(
  query: ListTenantsQuery
): Promise<{ data: TenantSummaryDto[]; meta: PaginationMeta }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (query.search) {
    values.push(`%${query.search}%`);
    conditions.push(
      `(t.name ILIKE $${values.length} OR t.slug ILIKE $${values.length} OR t.email ILIKE $${values.length})`
    );
  }
  if (query.status) {
    values.push(query.status);
    conditions.push(`t.status = $${values.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM tenants t ${where}`,
    values
  );
  const total = Number(countResult.rows[0]?.total ?? 0);

  values.push(query.limit, paginationOffset(query.page, query.limit));
  const { rows } = await pool.query<TenantListRow>(
    `${TENANT_LIST_SELECT}
     ${where}
     ORDER BY t.created_at DESC
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values
  );

  return {
    data: rows.map(mapTenantSummary),
    meta: paginationMeta(total, query.page, query.limit)
  };
}

export async function getTenantSummaryById(
  id: string
): Promise<TenantSummaryDto | null> {
  const { rows } = await pool.query<TenantListRow>(
    `${TENANT_LIST_SELECT} WHERE t.id = $1`,
    [id]
  );
  const row = rows[0];
  return row ? mapTenantSummary(row) : null;
}

export async function getTenantDetail(id: string): Promise<TenantDetailDto | null> {
  const summary = await getTenantSummaryById(id);
  if (!summary) return null;

  const [domains, settings, contracts] = await Promise.all([
    listDomains(id),
    getStorefrontSettings(id),
    pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM contracts WHERE tenant_id = $1',
      [id]
    )
  ]);

  return {
    ...summary,
    domains,
    settings,
    contractsCount: Number(contracts.rows[0]?.count ?? 0)
  };
}

export async function getTenantBySlug(slug: string): Promise<TenantRow | null> {
  const { rows } = await pool.query<TenantRow>(
    'SELECT * FROM tenants WHERE slug = $1',
    [slug]
  );
  return rows[0] ?? null;
}

export async function getTenantByHostname(hostname: string): Promise<TenantRow | null> {
  const { rows } = await pool.query<TenantRow>(
    `SELECT t.*
     FROM tenants t
     JOIN tenant_domains d ON d.tenant_id = t.id
     WHERE d.hostname = $1 AND d.status = 'active'
     LIMIT 1`,
    [hostname.toLowerCase()]
  );
  return rows[0] ?? null;
}

export interface CreateTenantInput {
  name: string;
  slug?: string;
  taxId?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  currency?: string;
  timezone?: string;
  notes?: string | null;
  status?: TenantStatus;
  featureCodes: string[];
  setupFeeWaived?: boolean;
  contractStatus?: 'draft' | 'trial' | 'active';
  owner?: {
    email: string;
    fullName: string;
  } | null;
  actorUserId: string;
  ip: string | null;
}

export interface CreateTenantResult {
  tenant: TenantDetailDto;
  ownerInviteToken: string | null;
}

export async function createTenant(
  input: CreateTenantInput
): Promise<CreateTenantResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const slug = (input.slug ?? slugify(input.name)).trim().toLowerCase();

    const slugExists = await client.query('SELECT 1 FROM tenants WHERE slug = $1', [slug]);
    if (slugExists.rowCount && slugExists.rowCount > 0) {
      throw AppError.conflict(`Ya existe un comercio con el slug "${slug}"`);
    }

    if (input.taxId) {
      const taxExists = await client.query('SELECT 1 FROM tenants WHERE tax_id = $1', [
        input.taxId
      ]);
      if (taxExists.rowCount && taxExists.rowCount > 0) {
        throw AppError.conflict('Ya existe un comercio con ese CUIT');
      }
    }

    const { rows } = await client.query<TenantRow>(
      `INSERT INTO tenants
         (name, slug, tax_id, email, phone, whatsapp, status, currency, timezone, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.name,
        slug,
        input.taxId ?? null,
        input.email?.trim().toLowerCase() ?? null,
        input.phone ?? null,
        input.whatsapp ?? null,
        input.status ?? 'active',
        input.currency ?? 'ARS',
        input.timezone ?? 'America/Argentina/Buenos_Aires',
        input.notes ?? null
      ]
    );

    const tenant = rows[0];
    if (!tenant) throw new Error('No se pudo crear el comercio');

    await client.query(
      `INSERT INTO storefront_settings (tenant_id, contact_email, contact_phone, whatsapp)
       VALUES ($1, $2, $3, $4)`,
      [tenant.id, input.email ?? null, input.phone ?? null, input.whatsapp ?? null]
    );

    await insertContract(client, {
      tenantId: tenant.id,
      featureCodes: input.featureCodes,
      status: input.contractStatus ?? 'active',
      setupFeeWaived: input.setupFeeWaived,
      actorUserId: input.actorUserId,
      ip: input.ip
    });

    let ownerInviteToken: string | null = null;
    if (input.owner) {
      const invited = await createInvitedUser(client, {
        tenantId: tenant.id,
        email: input.owner.email,
        fullName: input.owner.fullName,
        role: 'owner' satisfies TenantUserRole,
        actorUserId: input.actorUserId,
        ip: input.ip
      });
      ownerInviteToken = invited.inviteToken;
    }

    await recordAudit(client, {
      actorUserId: input.actorUserId,
      tenantId: tenant.id,
      action: 'tenant.created',
      entity: 'tenant',
      entityId: tenant.id,
      metadata: { slug, featureCodes: input.featureCodes },
      ip: input.ip
    });

    await client.query('COMMIT');

    const detail = await getTenantDetail(tenant.id);
    if (!detail) throw new Error('No se pudo leer el comercio creado');

    return { tenant: detail, ownerInviteToken };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export interface UpdateTenantInput {
  name?: string;
  taxId?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  status?: TenantStatus;
  currency?: string;
  timezone?: string;
  notes?: string | null;
}

export async function updateTenant(
  id: string,
  input: UpdateTenantInput,
  actorUserId: string,
  ip: string | null
): Promise<TenantDetailDto> {
  const current = await getTenantSummaryById(id);
  if (!current) throw AppError.notFound('Comercio no encontrado');

  if (input.taxId) {
    const duplicate = await pool.query(
      'SELECT 1 FROM tenants WHERE tax_id = $1 AND id <> $2',
      [input.taxId, id]
    );
    if (duplicate.rowCount && duplicate.rowCount > 0) {
      throw AppError.conflict('Ya existe un comercio con ese CUIT');
    }
  }

  await pool.query(
    `UPDATE tenants
     SET name = COALESCE($2, name),
         tax_id = CASE WHEN $3::boolean THEN $4 ELSE tax_id END,
         email = CASE WHEN $5::boolean THEN $6 ELSE email END,
         phone = CASE WHEN $7::boolean THEN $8 ELSE phone END,
         whatsapp = CASE WHEN $9::boolean THEN $10 ELSE whatsapp END,
         status = COALESCE($11, status),
         currency = COALESCE($12, currency),
         timezone = COALESCE($13, timezone),
         notes = CASE WHEN $14::boolean THEN $15 ELSE notes END
     WHERE id = $1`,
    [
      id,
      input.name ?? null,
      Object.prototype.hasOwnProperty.call(input, 'taxId'),
      input.taxId ?? null,
      Object.prototype.hasOwnProperty.call(input, 'email'),
      input.email?.trim().toLowerCase() ?? null,
      Object.prototype.hasOwnProperty.call(input, 'phone'),
      input.phone ?? null,
      Object.prototype.hasOwnProperty.call(input, 'whatsapp'),
      input.whatsapp ?? null,
      input.status ?? null,
      input.currency ?? null,
      input.timezone ?? null,
      Object.prototype.hasOwnProperty.call(input, 'notes'),
      input.notes ?? null
    ]
  );

  await recordAudit(pool, {
    actorUserId,
    tenantId: id,
    action: 'tenant.updated',
    entity: 'tenant',
    entityId: id,
    metadata: { changes: input },
    ip
  });

  const updated = await getTenantDetail(id);
  if (!updated) throw AppError.notFound('Comercio no encontrado');
  return updated;
}

// ---------------------------------------------------------------------------
// Dominios
// ---------------------------------------------------------------------------

interface DomainRow {
  id: string;
  tenant_id: string;
  hostname: string;
  is_primary: boolean;
  status: 'active' | 'disabled';
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapDomain(row: DomainRow): DomainDto {
  return {
    id: row.id,
    hostname: row.hostname,
    isPrimary: row.is_primary,
    status: row.status,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

export async function listDomains(tenantId: string): Promise<DomainDto[]> {
  const { rows } = await pool.query<DomainRow>(
    `SELECT * FROM tenant_domains
     WHERE tenant_id = $1
     ORDER BY is_primary DESC, created_at ASC`,
    [tenantId]
  );
  return rows.map(mapDomain);
}

export interface CreateDomainInput {
  hostname: string;
  isPrimary?: boolean;
  notes?: string | null;
}

export async function addDomain(
  tenantId: string,
  input: CreateDomainInput,
  actorUserId: string,
  ip: string | null
): Promise<DomainDto> {
  const tenant = await getTenantSummaryById(tenantId);
  if (!tenant) throw AppError.notFound('Comercio no encontrado');

  const duplicate = await pool.query('SELECT 1 FROM tenant_domains WHERE hostname = $1', [
    input.hostname
  ]);
  if (duplicate.rowCount && duplicate.rowCount > 0) {
    throw AppError.conflict('Ese dominio ya está asignado a un comercio');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (input.isPrimary) {
      await client.query(
        'UPDATE tenant_domains SET is_primary = false WHERE tenant_id = $1',
        [tenantId]
      );
    }

    const { rows } = await client.query<DomainRow>(
      `INSERT INTO tenant_domains (tenant_id, hostname, is_primary, notes)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [tenantId, input.hostname, input.isPrimary ?? false, input.notes ?? null]
    );

    const domain = rows[0];
    if (!domain) throw new Error('No se pudo agregar el dominio');

    await recordAudit(client, {
      actorUserId,
      tenantId,
      action: 'domain.added',
      entity: 'tenant_domain',
      entityId: domain.id,
      metadata: { hostname: domain.hostname, isPrimary: domain.is_primary },
      ip
    });

    await client.query('COMMIT');
    return mapDomain(domain);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export interface UpdateDomainInput {
  isPrimary?: boolean;
  status?: 'active' | 'disabled';
  notes?: string | null;
}

export async function updateDomain(
  tenantId: string,
  domainId: string,
  input: UpdateDomainInput,
  actorUserId: string,
  ip: string | null
): Promise<DomainDto> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const current = await client.query<DomainRow>(
      'SELECT * FROM tenant_domains WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
      [domainId, tenantId]
    );
    if (!current.rows[0]) throw AppError.notFound('Dominio no encontrado');

    if (input.isPrimary) {
      await client.query(
        'UPDATE tenant_domains SET is_primary = false WHERE tenant_id = $1',
        [tenantId]
      );
    }

    const { rows } = await client.query<DomainRow>(
      `UPDATE tenant_domains
       SET is_primary = COALESCE($3, is_primary),
           status = COALESCE($4, status),
           notes = CASE WHEN $5::boolean THEN $6 ELSE notes END
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [
        domainId,
        tenantId,
        input.isPrimary ?? null,
        input.status ?? null,
        Object.prototype.hasOwnProperty.call(input, 'notes'),
        input.notes ?? null
      ]
    );

    const updated = rows[0];
    if (!updated) throw AppError.notFound('Dominio no encontrado');

    await recordAudit(client, {
      actorUserId,
      tenantId,
      action: 'domain.updated',
      entity: 'tenant_domain',
      entityId: domainId,
      metadata: { changes: input },
      ip
    });

    await client.query('COMMIT');
    return mapDomain(updated);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function removeDomain(
  tenantId: string,
  domainId: string,
  actorUserId: string,
  ip: string | null
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<DomainRow>(
      `DELETE FROM tenant_domains
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [domainId, tenantId]
    );
    const removed = rows[0];
    if (!removed) throw AppError.notFound('Dominio no encontrado');

    await recordAudit(client, {
      actorUserId,
      tenantId,
      action: 'domain.removed',
      entity: 'tenant_domain',
      entityId: domainId,
      metadata: { hostname: removed.hostname },
      ip
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Branding / datos públicos
// ---------------------------------------------------------------------------

interface SettingsRow {
  tenant_id: string;
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  hero_title: string | null;
  hero_subtitle: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  instagram_url: string | null;
  whatsapp: string | null;
  policies: string | null;
  theme: Record<string, unknown>;
  updated_at: Date;
}

function mapSettings(row: SettingsRow): StorefrontSettingsDto {
  return {
    logoUrl: row.logo_url,
    primaryColor: row.primary_color,
    secondaryColor: row.secondary_color,
    heroTitle: row.hero_title,
    heroSubtitle: row.hero_subtitle,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    instagramUrl: row.instagram_url,
    whatsapp: row.whatsapp,
    policies: row.policies,
    theme: row.theme,
    updatedAt: toIso(row.updated_at)
  };
}

export async function getStorefrontSettings(
  tenantId: string
): Promise<StorefrontSettingsDto | null> {
  const { rows } = await pool.query<SettingsRow>(
    'SELECT * FROM storefront_settings WHERE tenant_id = $1',
    [tenantId]
  );
  const row = rows[0];
  return row ? mapSettings(row) : null;
}

export interface UpdateSettingsInput {
  logoUrl?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  heroTitle?: string | null;
  heroSubtitle?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  instagramUrl?: string | null;
  whatsapp?: string | null;
  policies?: string | null;
  theme?: Record<string, unknown>;
}

export async function updateStorefrontSettings(
  tenantId: string,
  input: UpdateSettingsInput,
  actorUserId: string,
  ip: string | null
): Promise<StorefrontSettingsDto> {
  const tenant = await getTenantSummaryById(tenantId);
  if (!tenant) throw AppError.notFound('Comercio no encontrado');

  await pool.query(
    `INSERT INTO storefront_settings (tenant_id)
     VALUES ($1)
     ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId]
  );

  const fields: string[] = [];
  const values: unknown[] = [tenantId];
  let index = 2;

  const mapping: [keyof UpdateSettingsInput, string][] = [
    ['logoUrl', 'logo_url'],
    ['primaryColor', 'primary_color'],
    ['secondaryColor', 'secondary_color'],
    ['heroTitle', 'hero_title'],
    ['heroSubtitle', 'hero_subtitle'],
    ['contactEmail', 'contact_email'],
    ['contactPhone', 'contact_phone'],
    ['instagramUrl', 'instagram_url'],
    ['whatsapp', 'whatsapp'],
    ['policies', 'policies']
  ];

  for (const [key, column] of mapping) {
    if (Object.prototype.hasOwnProperty.call(input, key)) {
      fields.push(`${column} = $${index}`);
      values.push(input[key] ?? null);
      index += 1;
    }
  }

  if (Object.prototype.hasOwnProperty.call(input, 'theme')) {
    fields.push(`theme = $${index}::jsonb`);
    values.push(JSON.stringify(input.theme ?? {}));
    index += 1;
  }

  if (fields.length > 0) {
    await pool.query(
      `UPDATE storefront_settings SET ${fields.join(', ')} WHERE tenant_id = $1`,
      values
    );
  }

  await recordAudit(pool, {
    actorUserId,
    tenantId,
    action: 'storefront.updated',
    entity: 'storefront_settings',
    entityId: tenantId,
    metadata: { fields: fields.length },
    ip
  });

  const settings = await getStorefrontSettings(tenantId);
  if (!settings) throw new Error('No se pudo leer la configuración');
  return settings;
}
