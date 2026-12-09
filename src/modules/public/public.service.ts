import { AppError } from '../../lib/AppError.js';
import { toIso } from '../../lib/serialize.js';
import { getActiveFeaturesForTenant } from '../features/features.service.js';
import {
  getStorefrontSettings,
  getTenantByHostname,
  getTenantBySlug,
  listDomains,
  type StorefrontSettingsDto,
  type TenantRow
} from '../tenants/tenants.service.js';
import { pool } from '../../db/pool.js';

export interface StoreConfigDto {
  tenant: {
    id: string;
    name: string;
    slug: string;
    currency: string;
    timezone: string;
    status: string;
  };
  branding: StorefrontSettingsDto | null;
  features: { code: string; name: string }[];
  domains: { hostname: string; isPrimary: boolean }[];
  generatedAt: string;
}

async function buildConfig(tenant: TenantRow): Promise<StoreConfigDto> {
  const [features, branding, domains] = await Promise.all([
    getActiveFeaturesForTenant(tenant.id),
    getStorefrontSettings(tenant.id),
    listDomains(tenant.id)
  ]);

  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      currency: tenant.currency,
      timezone: tenant.timezone,
      status: tenant.status
    },
    branding,
    features: features.map((feature) => ({ code: feature.code, name: feature.name })),
    domains: domains
      .filter((domain) => domain.status === 'active')
      .map((domain) => ({ hostname: domain.hostname, isPrimary: domain.isPrimary })),
    generatedAt: new Date().toISOString()
  };
}

export async function getStoreConfigBySlug(slug: string): Promise<StoreConfigDto> {
  const tenant = await getTenantBySlug(slug);
  if (!tenant) throw AppError.notFound('Comercio no encontrado');
  if (tenant.status !== 'active') {
    throw new AppError(423, 'TENANT_INACTIVE', 'La tienda no está disponible');
  }
  return buildConfig(tenant);
}

export async function getStoreConfigByHost(host: string): Promise<StoreConfigDto> {
  const tenant = await getTenantByHostname(host);
  if (!tenant) throw AppError.notFound('No hay una tienda configurada para ese dominio');
  if (tenant.status !== 'active') {
    throw new AppError(423, 'TENANT_INACTIVE', 'La tienda no está disponible');
  }
  return buildConfig(tenant);
}

export interface ResolvedStoreDto {
  tenantId: string;
  slug: string;
  name: string;
  primaryDomain: string | null;
  features: string[];
}

export async function resolveStoreByHost(host: string): Promise<ResolvedStoreDto> {
  const tenant = await getTenantByHostname(host);
  if (!tenant) throw AppError.notFound('No hay una tienda configurada para ese dominio');

  const features = await getActiveFeaturesForTenant(tenant.id);

  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    primaryDomain: host.toLowerCase(),
    features: features.map((feature) => feature.code)
  };
}

/**
 * Catálogo público de funcionalidades. No requiere autenticación y es útil
 * para la web de NUVORA y para cualquier integración.
 */
export async function listPublicFeatures(): Promise<
  {
    code: string;
    name: string;
    description: string | null;
    priceMonthly: number;
    sortOrder: number;
  }[]
> {
  const { rows } = await pool.query<{
    code: string;
    name: string;
    description: string | null;
    price_monthly: string;
    sort_order: number;
    updated_at: Date;
  }>(
    `SELECT code, name, description, price_monthly, sort_order, updated_at
     FROM features
     WHERE is_active = true
     ORDER BY sort_order, name`
  );

  return rows.map((row) => ({
    code: row.code,
    name: row.name,
    description: row.description,
    priceMonthly: Number(row.price_monthly),
    sortOrder: row.sort_order
  }));
}

export async function getPublicPricing(): Promise<{
  features: Awaited<ReturnType<typeof listPublicFeatures>>;
  setup: { withStore: number; withoutStore: number };
  thirdFeatureDiscountPct: number;
  updatedAt: string;
}> {
  const features = await listPublicFeatures();
  return {
    features,
    setup: { withStore: 65000, withoutStore: 35000 },
    thirdFeatureDiscountPct: 50,
    updatedAt: toIso(new Date()) ?? new Date().toISOString()
  };
}
