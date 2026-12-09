import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  auth,
  closeDatabase,
  closeTestApp,
  createTenant,
  createTestApp,
  login,
  SUPERADMIN
} from './helpers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await closeTestApp(app);
  await closeDatabase();
});

describe('salud y autenticación', () => {
  it('responde el health check', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('ok');
  });

  it('rechaza credenciales inválidas con el formato de error propio', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: SUPERADMIN.email, password: 'incorrecta' }
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Email o contraseña incorrectos' }
    });
  });

  it('inicia sesión como superadmin y devuelve el perfil', async () => {
    const tokens = await login(app, SUPERADMIN.email, SUPERADMIN.password);
    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: auth(tokens.accessToken)
    });
    expect(me.statusCode).toBe(200);
    const body = me.json();
    expect(body.user.role).toBe('superadmin');
    expect(body.scope).toBe('platform');
    expect(body.features).toEqual([]);
  });

  it('rota el refresh token y rechaza el anterior', async () => {
    const tokens = await login(app, SUPERADMIN.email, SUPERADMIN.password);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: tokens.refreshToken }
    });
    expect(first.statusCode).toBe(200);
    const rotated = first.json();
    expect(rotated.refreshToken).not.toBe(tokens.refreshToken);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: tokens.refreshToken }
    });
    expect(replay.statusCode).toBe(401);
  });
});

describe('comercios, contratos y roles', () => {
  it('crea un comercio con las tres funcionalidades y calcula el total', async () => {
    const tokens = await login(app, SUPERADMIN.email, SUPERADMIN.password);
    const created = await createTenant(app, tokens.accessToken);

    expect(created.tenant.monthlyTotal).toBe(43000);
    expect(created.tenant.features.sort()).toEqual(['stock', 'tienda', 'ventas']);
    expect(created.tenant.contract.status).toBe('active');
    expect(created.ownerInviteToken).toBeTruthy();

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/tenants/${created.tenant.id}`,
      headers: auth(tokens.accessToken)
    });
    expect(detail.statusCode).toBe(200);
    const contract = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/${created.tenant.contract.id}`,
      headers: auth(tokens.accessToken)
    });
    const contractBody = contract.json();
    expect(contractBody.setupFee).toBe(65000);
    const stock = contractBody.items.find((item: { code: string }) => item.code === 'stock');
    expect(stock.discountPct).toBe(50);
    expect(stock.finalPrice).toBe(6000);
  });

  it('invita al owner, acepta la invitación y limita sus permisos', async () => {
    const admin = await login(app, SUPERADMIN.email, SUPERADMIN.password);
    const created = await createTenant(app, admin.accessToken, {
      name: 'Comercio Roles',
      owner: { email: 'owner.roles@test.com', fullName: 'Owner Roles' }
    });

    const accept = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      payload: { token: created.ownerInviteToken, password: 'owner12345' }
    });
    expect(accept.statusCode).toBe(200);
    const ownerTokens = accept.json();

    const tenant = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants/current',
      headers: auth(ownerTokens.accessToken)
    });
    expect(tenant.statusCode).toBe(200);
    expect(tenant.json().name).toBe('Comercio Roles');

    const forbiddenTenants = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants',
      headers: auth(ownerTokens.accessToken)
    });
    expect(forbiddenTenants.statusCode).toBe(403);

    const forbiddenMetrics = await app.inject({
      method: 'GET',
      url: '/api/v1/metrics/overview',
      headers: auth(ownerTokens.accessToken)
    });
    expect(forbiddenMetrics.statusCode).toBe(403);

    const contract = await app.inject({
      method: 'GET',
      url: '/api/v1/contracts/current',
      headers: auth(ownerTokens.accessToken)
    });
    expect(contract.statusCode).toBe(200);
    expect(contract.json().monthlyTotal).toBe(43000);
  });

  it('publica la configuración de la tienda y respeta la suspensión', async () => {
    const admin = await login(app, SUPERADMIN.email, SUPERADMIN.password);
    const created = await createTenant(app, admin.accessToken, {
      name: 'Tienda Pública',
      slug: 'tienda-publica',
      owner: null
    });

    const domain = await app.inject({
      method: 'POST',
      url: `/api/v1/tenants/${created.tenant.id}/domains`,
      headers: auth(admin.accessToken),
      payload: { hostname: 'https://www.tienda-publica.com/catalogo', isPrimary: true }
    });
    expect(domain.statusCode).toBe(201);
    expect(domain.json().hostname).toBe('www.tienda-publica.com');

    const bySlug = await app.inject({
      method: 'GET',
      url: '/api/v1/public/stores/tienda-publica/config'
    });
    expect(bySlug.statusCode).toBe(200);
    expect(bySlug.json().tenant.name).toBe('Tienda Pública');
    expect(bySlug.json().features.map((f: { code: string }) => f.code)).toContain('tienda');

    const byHost = await app.inject({
      method: 'GET',
      url: '/api/v1/public/resolve?host=www.tienda-publica.com'
    });
    expect(byHost.statusCode).toBe(200);
    expect(byHost.json().slug).toBe('tienda-publica');

    const suspend = await app.inject({
      method: 'PATCH',
      url: `/api/v1/tenants/${created.tenant.id}`,
      headers: auth(admin.accessToken),
      payload: { status: 'suspended' }
    });
    expect(suspend.statusCode).toBe(200);

    const suspended = await app.inject({
      method: 'GET',
      url: '/api/v1/public/stores/tienda-publica/config'
    });
    expect(suspended.statusCode).toBe(423);
    expect(suspended.json().error.code).toBe('TENANT_INACTIVE');
  });

  it('registra las acciones en auditoría y calcula métricas', async () => {
    const admin = await login(app, SUPERADMIN.email, SUPERADMIN.password);

    const audit = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?limit=100',
      headers: auth(admin.accessToken)
    });
    expect(audit.statusCode).toBe(200);
    const actions = audit.json().data.map((row: { action: string }) => row.action);
    expect(actions).toContain('tenant.created');
    expect(actions).toContain('domain.added');

    const metrics = await app.inject({
      method: 'GET',
      url: '/api/v1/metrics/overview',
      headers: auth(admin.accessToken)
    });
    expect(metrics.statusCode).toBe(200);
    const body = metrics.json();
    expect(body.tenants.total).toBeGreaterThanOrEqual(3);
    expect(body.revenue.mrr).toBeGreaterThan(0);
    expect(body.featureAdoption).toHaveLength(3);
  });
});
