import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db/pool.js';
import { expireTrials } from '../src/modules/contracts/contracts.service.js';
import {
  auth,
  closeDatabase,
  closeTestApp,
  createTestApp
} from './helpers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await closeTestApp(app);
  await closeDatabase();
});

async function register(payload: {
  fullName: string;
  email: string;
  password?: string;
}) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      password: 'claveSegura123',
      ...payload
    }
  });
}

describe('autoservicio: registro y alta del comercio', () => {
  it('crea la cuenta, luego el comercio con trial y tokens nuevos', async () => {
    const registration = await register({
      fullName: 'Ana Trial',
      email: 'ana@nuvora.test'
    });
    expect(registration.statusCode).toBe(201);

    const account = registration.json();
    expect(account.user.role).toBe('owner');
    expect(account.user.status).toBe('active');
    expect(account.user.tenantId).toBeNull();
    expect(account.accessToken).toBeTruthy();
    expect(account.refreshToken).toBeTruthy();

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: auth(account.accessToken)
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().features).toEqual([]);
    expect(me.json().scope).toBe('tenant');

    const onboarding = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/business',
      headers: auth(account.accessToken),
      payload: {
        name: 'Tienda Ana',
        slug: 'tienda-ana',
        email: 'ana@tienda.test',
        whatsapp: '5491100000000'
      }
    });
    expect(onboarding.statusCode).toBe(201);

    const created = onboarding.json();
    expect(created.tenant.slug).toBe('tienda-ana');
    expect(created.tenant.email).toBe('ana@tienda.test');
    expect(created.tenant.contract.status).toBe('trial');
    expect(created.tenant.contract.trialEndsAt).toBeTruthy();
    expect(created.tenant.features).toEqual(['tienda', 'ventas', 'stock']);
    expect(created.user.tenantId).toBe(created.tenant.id);
    expect(created.accessToken).not.toBe(account.accessToken);

    const trialDays =
      (Date.parse(created.trialEndsAt) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(trialDays).toBeGreaterThan(29);
    expect(trialDays).toBeLessThanOrEqual(31);

    const current = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants/current',
      headers: auth(created.accessToken)
    });
    expect(current.statusCode).toBe(200);
    expect(current.json().id).toBe(created.tenant.id);

    const contract = await app.inject({
      method: 'GET',
      url: '/api/v1/contracts/current',
      headers: auth(created.accessToken)
    });
    expect(contract.statusCode).toBe(200);
    expect(contract.json().status).toBe('trial');
    expect(contract.json().trialEndsAt).toBeTruthy();
    expect(contract.json().items).toHaveLength(3);
    expect(contract.json().monthlyTotal).toBe(43000);

    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/v1/tenants/current',
      headers: auth(created.accessToken),
      payload: { name: 'Tienda Ana Renovada' }
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().name).toBe('Tienda Ana Renovada');

    const meAlias = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants/me',
      headers: auth(created.accessToken)
    });
    expect(meAlias.statusCode).toBe(200);
    expect(meAlias.json().name).toBe('Tienda Ana Renovada');

    // El token viejo (sin comercio) no puede volver a ejecutar el alta.
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/business',
      headers: auth(account.accessToken),
      payload: { name: 'Otro negocio' }
    });
    expect(replay.statusCode).toBe(409);

    // El refresh token emitido en el registro quedó revocado.
    const oldRefresh = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: account.refreshToken }
    });
    expect(oldRefresh.statusCode).toBe(401);

    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: created.refreshToken }
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().user.tenantId).toBe(created.tenant.id);
  });

  it('rechaza un email ya registrado', async () => {
    const response = await register({
      fullName: 'Otra Ana',
      email: 'ana@nuvora.test'
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CONFLICT');
  });

  it('rechaza contraseñas débiles', async () => {
    const response = await register({
      fullName: 'Clave Corta',
      email: 'corta@nuvora.test',
      password: '123'
    });
    expect(response.statusCode).toBe(400);
  });

  it('resuelve slug duplicado y genera uno automático', async () => {
    const registration = await register({
      fullName: 'Beto Trial',
      email: 'beto@nuvora.test'
    });
    expect(registration.statusCode).toBe(201);
    const token = registration.json().accessToken as string;

    const duplicated = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/business',
      headers: auth(token),
      payload: { name: 'Tienda Beto', slug: 'tienda-ana' }
    });
    expect(duplicated.statusCode).toBe(409);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/business',
      headers: auth(token),
      payload: { name: 'Tienda Beto' }
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().tenant.slug).toBe('tienda-beto');

    const emptyPatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/tenants/current',
      headers: auth(created.json().accessToken),
      payload: {}
    });
    expect(emptyPatch.statusCode).toBe(400);
  });

  it('pasa a activo un trial vencido al ejecutar el cierre', async () => {
    const registration = await register({
      fullName: 'Trial Vencido',
      email: 'vencido@nuvora.test'
    });
    expect(registration.statusCode).toBe(201);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/business',
      headers: auth(registration.json().accessToken),
      payload: { name: 'Comercio Vencido', slug: 'comercio-vencido' }
    });
    expect(created.statusCode).toBe(201);

    await pool.query(
      `UPDATE contracts
       SET trial_ends_at = now() - interval '1 day'
       WHERE tenant_id = $1 AND status = 'trial'`,
      [created.json().tenant.id]
    );

    const result = await expireTrials();
    expect(result.expired).toBeGreaterThanOrEqual(1);

    const contract = await app.inject({
      method: 'GET',
      url: '/api/v1/contracts/current',
      headers: auth(created.json().accessToken)
    });
    expect(contract.statusCode).toBe(200);
    expect(contract.json().status).toBe('active');
  });
});
