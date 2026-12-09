import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/AppError.js';
import { normalizeHostname } from '../../lib/slugify.js';
import { hostnameSchema, emailSchema, errorResponseSchema, paginationQuerySchema, uuidSchema } from '../../schemas/common.js';
import { tokenPairSchema } from '../../schemas/identity.js';
import { createOwnTenant } from '../onboarding/onboarding.service.js';
import {
  addDomain,
  createTenant,
  getTenantDetail,
  listTenants,
  removeDomain,
  TENANT_STATUSES,
  updateDomain,
  updateStorefrontSettings,
  updateTenant
} from './tenants.service.js';

const tenantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  whatsapp: z.string().nullable(),
  status: z.enum(TENANT_STATUSES),
  currency: z.string(),
  timezone: z.string(),
  notes: z.string().nullable(),
  primaryDomain: z.string().nullable(),
  contract: z
    .object({
      id: z.string(),
      contractNumber: z.string(),
      status: z.string(),
      trialEndsAt: z.string().nullable()
    })
    .nullable(),
  monthlyTotal: z.number(),
  features: z.array(z.string()),
  usersCount: z.number().int(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable()
});

const domainSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  isPrimary: z.boolean(),
  status: z.enum(['active', 'disabled']),
  notes: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable()
});

const settingsSchema = z.object({
  logoUrl: z.string().nullable(),
  primaryColor: z.string().nullable(),
  secondaryColor: z.string().nullable(),
  heroTitle: z.string().nullable(),
  heroSubtitle: z.string().nullable(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  instagramUrl: z.string().nullable(),
  whatsapp: z.string().nullable(),
  policies: z.string().nullable(),
  theme: z.record(z.string(), z.unknown()),
  updatedAt: z.string().nullable()
});

const tenantDetailSchema = tenantSummarySchema.extend({
  domains: z.array(domainSchema),
  settings: settingsSchema.nullable(),
  contractsCount: z.number().int()
});

const tenantInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug inválido')
    .optional(),
  taxId: z.string().trim().max(30).nullable().optional(),
  email: emailSchema.nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  timezone: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(TENANT_STATUSES).optional(),
  featureCodes: z.array(z.string().trim().min(1)).min(1),
  setupFeeWaived: z.boolean().optional(),
  contractStatus: z.enum(['draft', 'trial', 'active']).optional(),
  owner: z
    .object({
      email: emailSchema,
      fullName: z.string().trim().min(2).max(120)
    })
    .nullable()
    .optional()
});

const onboardingInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug inválido')
    .optional(),
  email: emailSchema.nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional()
});

const onboardingResultSchema = tokenPairSchema.extend({
  tenant: tenantDetailSchema,
  trialEndsAt: z.string()
});

const currentTenantInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    taxId: z.string().trim().max(30).nullable().optional(),
    email: emailSchema.nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    whatsapp: z.string().trim().max(40).nullable().optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    timezone: z.string().trim().max(80).optional(),
    notes: z.string().trim().max(2000).nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Enviá al menos un campo para actualizar'
  });

function sessionFrom(request: {
  ip: string;
  headers: Record<string, string | string[] | undefined>;
}): { ip: string; userAgent: string | null } {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 500) : null
  };
}

export const tenantsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/tenants',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Comercios'],
        summary: 'Listar comercios con su contrato y funcionalidades',
        security: [{ bearerAuth: [] }],
        querystring: paginationQuerySchema.extend({
          search: z.string().trim().max(120).optional(),
          status: z.enum(TENANT_STATUSES).optional()
        }),
        response: {
          200: z.object({
            data: z.array(tenantSummarySchema),
            meta: z.object({
              page: z.number().int(),
              limit: z.number().int(),
              total: z.number().int(),
              totalPages: z.number().int()
            })
          })
        }
      }
    },
    async (request) => {
      return listTenants(request.query);
    }
  );

  app.post(
    '/tenants',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Comercios'],
        summary: 'Crear comercio, contrato y (opcionalmente) invitar al owner',
        security: [{ bearerAuth: [] }],
        body: tenantInputSchema,
        response: {
          201: z.object({
            tenant: tenantDetailSchema,
            ownerInviteToken: z.string().optional()
          }),
          409: errorResponseSchema
        }
      }
    },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();

      const result = await createTenant({
        ...request.body,
        actorUserId: auth.userId,
        ip: request.ip
      });

      reply.code(201);
      return {
        tenant: result.tenant,
        ...(env.EXPOSE_AUTH_TOKENS && result.ownerInviteToken
          ? { ownerInviteToken: result.ownerInviteToken }
          : {})
      };
    }
  );

  app.post(
    '/onboarding/business',
    {
      preHandler: [app.authenticate],
      schema: {
        tags: ['Comercios'],
        summary: 'Crear el comercio propio e iniciar el período de prueba',
        description:
          'Requiere un usuario owner registrado sin comercio. Crea el comercio, un contrato trial de 30 días con todas las funcionalidades activas y devuelve tokens nuevos.',
        security: [{ bearerAuth: [] }],
        body: onboardingInputSchema,
        response: {
          201: onboardingResultSchema,
          403: errorResponseSchema,
          409: errorResponseSchema
        }
      }
    },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();

      const result = await createOwnTenant({
        userId: auth.userId,
        name: request.body.name,
        slug: request.body.slug,
        email: request.body.email ?? null,
        phone: request.body.phone ?? null,
        whatsapp: request.body.whatsapp ?? null,
        session: sessionFrom(request)
      });

      reply.code(201);
      return {
        ...result.tokens,
        tenant: result.tenant,
        trialEndsAt: result.trialEndsAt
      };
    }
  );

  // `/tenants/me` es el nombre público del recurso propio; `/tenants/current`
  // se mantiene como alias por compatibilidad con integraciones existentes.
  for (const path of ['/tenants/current', '/tenants/me'] as const) {
    app.get(
      path,
      {
        preHandler: [app.authenticate, app.requireTenantRole(['owner', 'admin', 'staff'])],
        schema: {
          tags: ['Comercios'],
          summary: 'Datos del comercio propio (solo lectura para el equipo)',
          security: [{ bearerAuth: [] }],
          response: { 200: tenantDetailSchema }
        }
      },
      async (request) => {
        const tenantId = request.auth?.tenantId;
        if (!tenantId) throw AppError.forbidden('Este recurso requiere un comercio');
        const tenant = await getTenantDetail(tenantId);
        if (!tenant) throw AppError.notFound('Comercio no encontrado');
        return tenant;
      }
    );

    app.patch(
      path,
      {
        preHandler: [app.authenticate, app.requireTenantRole(['owner', 'admin'])],
        schema: {
          tags: ['Comercios'],
          summary: 'Actualizar los datos del comercio propio',
          description:
            'El slug no se puede cambiar desde acá para no romper enlaces ni la tienda.',
          security: [{ bearerAuth: [] }],
          body: currentTenantInputSchema,
          response: {
            200: tenantDetailSchema,
            404: errorResponseSchema,
            409: errorResponseSchema
          }
        }
      },
      async (request) => {
        const auth = request.auth;
        if (!auth?.tenantId) throw AppError.forbidden('Este recurso requiere un comercio');
        return updateTenant(auth.tenantId, request.body, auth.userId, request.ip);
      }
    );
  }

  app.get(
    '/tenants/:id',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Comercios'],
        summary: 'Detalle de un comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 200: tenantDetailSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const tenant = await getTenantDetail(request.params.id);
      if (!tenant) throw AppError.notFound('Comercio no encontrado');
      return tenant;
    }
  );

  app.patch(
    '/tenants/:id',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Comercios'],
        summary: 'Actualizar datos o estado de un comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z
          .object({
            name: z.string().trim().min(2).max(120).optional(),
            taxId: z.string().trim().max(30).nullable().optional(),
            email: emailSchema.nullable().optional(),
            phone: z.string().trim().max(40).nullable().optional(),
            whatsapp: z.string().trim().max(40).nullable().optional(),
            status: z.enum(TENANT_STATUSES).optional(),
            currency: z.string().regex(/^[A-Z]{3}$/).optional(),
            timezone: z.string().trim().max(80).optional(),
            notes: z.string().trim().max(2000).nullable().optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: tenantDetailSchema, 404: errorResponseSchema, 409: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return updateTenant(request.params.id, request.body, auth.userId, request.ip);
    }
  );

  app.put(
    '/tenants/:id/storefront',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Comercios'],
        summary: 'Actualizar branding y datos públicos de la tienda',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z
          .object({
            logoUrl: z.string().url().max(500).nullable().optional(),
            primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
            secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
            heroTitle: z.string().trim().max(160).nullable().optional(),
            heroSubtitle: z.string().trim().max(300).nullable().optional(),
            contactEmail: emailSchema.nullable().optional(),
            contactPhone: z.string().trim().max(40).nullable().optional(),
            instagramUrl: z.string().url().max(300).nullable().optional(),
            whatsapp: z.string().trim().max(40).nullable().optional(),
            policies: z.string().trim().max(5000).nullable().optional(),
            theme: z.record(z.string(), z.unknown()).optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: settingsSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return updateStorefrontSettings(request.params.id, request.body, auth.userId, request.ip);
    }
  );

  // -------------------------------------------------------------------------
  // Dominios (solo superadmin)
  // -------------------------------------------------------------------------

  app.get(
    '/tenants/:id/domains',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Dominios'],
        summary: 'Listar dominios de un comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 200: z.array(domainSchema) }
      }
    },
    async (request) => {
      const tenant = await getTenantDetail(request.params.id);
      if (!tenant) throw AppError.notFound('Comercio no encontrado');
      return tenant.domains;
    }
  );

  app.post(
    '/tenants/:id/domains',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Dominios'],
        summary: 'Asignar un dominio propio al comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z.object({
          hostname: z.string().trim().min(3).max(300),
          isPrimary: z.boolean().optional(),
          notes: z.string().trim().max(500).nullable().optional()
        }),
        response: { 201: domainSchema, 404: errorResponseSchema, 409: errorResponseSchema }
      }
    },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();

      const hostname = normalizeHostname(request.body.hostname);
      const parsed = hostnameSchema.safeParse(hostname);
      if (!parsed.success) {
        throw AppError.badRequest(
          'Dominio inválido. Usá solo minúsculas, números, guiones y al menos un punto.'
        );
      }
      const domain = await addDomain(
        request.params.id,
        { ...request.body, hostname: parsed.data },
        auth.userId,
        request.ip
      );
      reply.code(201);
      return domain;
    }
  );

  app.patch(
    '/tenants/:id/domains/:domainId',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Dominios'],
        summary: 'Actualizar estado o dominio principal',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema, domainId: uuidSchema }),
        body: z
          .object({
            isPrimary: z.boolean().optional(),
            status: z.enum(['active', 'disabled']).optional(),
            notes: z.string().trim().max(500).nullable().optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: domainSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return updateDomain(
        request.params.id,
        request.params.domainId,
        request.body,
        auth.userId,
        request.ip
      );
    }
  );

  app.delete(
    '/tenants/:id/domains/:domainId',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Dominios'],
        summary: 'Quitar un dominio del comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema, domainId: uuidSchema }),
        response: { 200: z.object({ success: z.literal(true) }), 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      await removeDomain(request.params.id, request.params.domainId, auth.userId, request.ip);
      return { success: true as const };
    }
  );
};
