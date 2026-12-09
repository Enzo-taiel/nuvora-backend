import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { hashPassword } from '../src/lib/password.js';

export const SUPERADMIN = {
  email: 'admin@nuvora.test',
  password: 'superadmin123',
  fullName: 'NUVORA Test'
};

export async function prepareDatabase(): Promise<void> {
  await runMigrations(pool);
  await pool.query(
    `TRUNCATE TABLE audit_logs, user_tokens, user_refresh_tokens, contract_items,
       contracts, tenant_domains, storefront_settings, users, tenants
     RESTART IDENTITY CASCADE`
  );
  await pool.query(`DELETE FROM features WHERE code NOT IN ('tienda', 'ventas', 'stock')`);

  const passwordHash = await hashPassword(SUPERADMIN.password);
  await pool.query(
    `INSERT INTO users (tenant_id, email, password_hash, full_name, role, status)
     VALUES (NULL, $1, $2, $3, 'superadmin', 'active')
     ON CONFLICT (lower(email)) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           status = 'active'`,
    [SUPERADMIN.email, passwordHash, SUPERADMIN.fullName]
  );
}

export async function createTestApp(): Promise<FastifyInstance> {
  await prepareDatabase();
  return buildApp({ logger: false });
}

export async function closeTestApp(app: FastifyInstance): Promise<void> {
  await app.close();
}

export async function login(
  app: FastifyInstance,
  email: string,
  password: string
): Promise<{ accessToken: string; refreshToken: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password }
  });
  if (response.statusCode !== 200) {
    throw new Error(`Login falló (${response.statusCode}): ${response.body}`);
  }
  return response.json();
}

export function auth(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

export async function createTenant(
  app: FastifyInstance,
  token: string,
  overrides: Record<string, unknown> = {}
): Promise<{
  tenant: {
    id: string;
    slug: string;
    monthlyTotal: number;
    features: string[];
    contract: { id: string; status: string };
  };
  ownerInviteToken?: string;
}> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/tenants',
    headers: auth(token),
    payload: {
      name: 'Comercio Test',
      email: 'comercio@test.com',
      featureCodes: ['tienda', 'ventas', 'stock'],
      owner: { email: 'owner@test.com', fullName: 'Owner Test' },
      ...overrides
    }
  });
  if (response.statusCode !== 201) {
    throw new Error(`No se pudo crear el comercio (${response.statusCode}): ${response.body}`);
  }
  return response.json();
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
