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
let adminToken: string;

beforeAll(async () => {
  app = await createTestApp();
  const tokens = await login(app, SUPERADMIN.email, SUPERADMIN.password);
  adminToken = tokens.accessToken;
});

afterAll(async () => {
  await closeTestApp(app);
  await closeDatabase();
});

async function createOwnerSession(name: string, email: string) {
  const created = await createTenant(app, adminToken, {
    name,
    owner: { email, fullName: `Owner ${name}` }
  });
  const accept = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/accept-invite',
    payload: { token: created.ownerInviteToken, password: 'owner12345' }
  });
  expect(accept.statusCode).toBe(200);
  return { created, owner: accept.json() };
}

describe('contratos', () => {
  it('recalcula descuentos al agregar y quitar funcionalidades', async () => {
    const { created } = await createOwnerSession('Contrato Dinámico', 'owner.dinamico@test.com');
    const contractId = created.tenant.contract.id;

    const two = await app.inject({
      method: 'PATCH',
      url: `/api/v1/contracts/${contractId}`,
      headers: auth(adminToken),
      payload: { featureCodes: ['tienda', 'stock'] }
    });
    expect(two.statusCode).toBe(200);
    expect(two.json().monthlyTotal).toBe(34000);
    const activeTwo = two.json().items.filter((item: { status: string }) => item.status === 'active');
    expect(activeTwo).toHaveLength(2);
    expect(activeTwo.every((item: { discountPct: number }) => item.discountPct === 0)).toBe(true);

    const three = await app.inject({
      method: 'PATCH',
      url: `/api/v1/contracts/${contractId}`,
      headers: auth(adminToken),
      payload: { featureCodes: ['tienda', 'ventas', 'stock'] }
    });
    expect(three.statusCode).toBe(200);
    expect(three.json().monthlyTotal).toBe(43000);

    const activeThree = three.json().items.filter(
      (item: { status: string }) => item.status === 'active'
    );
    expect(activeThree).toHaveLength(3);
    const stock = activeThree.find((item: { code: string }) => item.code === 'stock');
    expect(stock.discountPct).toBe(50);
  });

  it('cobra y revierte el setup', async () => {
    const { created } = await createOwnerSession('Contrato Setup', 'owner.setup@test.com');
    const contractId = created.tenant.contract.id;

    const paid = await app.inject({
      method: 'POST',
      url: `/api/v1/contracts/${contractId}/setup-fee`,
      headers: auth(adminToken),
      payload: { paid: true }
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().setupFeePaidAt).toBeTruthy();

    const pending = await app.inject({
      method: 'POST',
      url: `/api/v1/contracts/${contractId}/setup-fee`,
      headers: auth(adminToken),
      payload: { paid: false }
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json().setupFeePaidAt).toBeNull();
  });

  it('aplica setup de $35.000 sin tienda online', async () => {
    const created = await createTenant(app, adminToken, {
      name: 'Solo Ventas',
      featureCodes: ['ventas', 'stock'],
      owner: null
    });
    expect(created.tenant.monthlyTotal).toBe(27000);

    const contract = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/${created.tenant.contract.id}`,
      headers: auth(adminToken)
    });
    expect(contract.json().setupFee).toBe(35000);
  });

  it('no permite dos contratos vigentes para el mismo comercio', async () => {
    const { created } = await createOwnerSession('Contrato Único', 'owner.unico@test.com');
    const second = await app.inject({
      method: 'POST',
      url: `/api/v1/tenants/${created.tenant.id}/contracts`,
      headers: auth(adminToken),
      payload: { featureCodes: ['stock'] }
    });
    expect(second.statusCode).toBe(409);
  });
});

describe('dominios', () => {
  it('normaliza el hostname y evita duplicados', async () => {
    const { created } = await createOwnerSession('Dominios', 'owner.dominios@test.com');

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/tenants/${created.tenant.id}/domains`,
      headers: auth(adminToken),
      payload: { hostname: 'Tienda.Ejemplo.com', isPrimary: true }
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().hostname).toBe('tienda.ejemplo.com');

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/v1/tenants/${created.tenant.id}/domains`,
      headers: auth(adminToken),
      payload: { hostname: 'tienda.ejemplo.com' }
    });
    expect(duplicate.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/tenants/${created.tenant.id}/domains`,
      headers: auth(adminToken),
      payload: { hostname: 'sin-punto' }
    });
    expect(invalid.statusCode).toBe(400);
  });
});

describe('usuarios del comercio', () => {
  it('el owner invita staff y el staff no puede invitar', async () => {
    const { created, owner } = await createOwnerSession('Equipo', 'owner.equipo@test.com');

    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/users/invite',
      headers: auth(owner.accessToken),
      payload: { email: 'staff@test.com', fullName: 'Staff Test', role: 'staff' }
    });
    expect(invite.statusCode).toBe(201);
    expect(invite.json().inviteToken).toBeTruthy();

    const accept = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      payload: { token: invite.json().inviteToken, password: 'staff12345' }
    });
    expect(accept.statusCode).toBe(200);

    const staffInvite = await app.inject({
      method: 'POST',
      url: '/api/v1/users/invite',
      headers: auth(accept.json().accessToken),
      payload: { email: 'otro@test.com', fullName: 'Otro', role: 'staff' }
    });
    expect(staffInvite.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: auth(owner.accessToken)
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(2);

    const tenant = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants/current',
      headers: auth(accept.json().accessToken)
    });
    expect(tenant.statusCode).toBe(200);
    expect(tenant.json().id).toBe(created.tenant.id);
  });

  it('impide que el owner se quite a sí mismo el rol', async () => {
    const { owner } = await createOwnerSession('Auto Owner', 'owner.auto@test.com');

    const users = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: auth(owner.accessToken)
    });
    const self = users.json().find((user: { email: string }) => user.email === 'owner.auto@test.com');

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${self.id}`,
      headers: auth(owner.accessToken),
      payload: { role: 'staff' }
    });
    expect(response.statusCode).toBe(400);
  });
});
