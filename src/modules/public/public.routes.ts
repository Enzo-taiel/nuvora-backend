import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { errorResponseSchema } from '../../schemas/common.js';
import { normalizeHostname } from '../../lib/slugify.js';
import {
  getPublicPricing,
  getStoreConfigByHost,
  getStoreConfigBySlug,
  listPublicFeatures,
  resolveStoreByHost
} from './public.service.js';

const brandingSchema = z.object({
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

const storeConfigSchema = z.object({
  tenant: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    currency: z.string(),
    timezone: z.string(),
    status: z.string()
  }),
  branding: brandingSchema.nullable(),
  features: z.array(z.object({ code: z.string(), name: z.string() })),
  domains: z.array(z.object({ hostname: z.string(), isPrimary: z.boolean() })),
  generatedAt: z.string()
});

export const publicRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/public/features',
    {
      schema: {
        tags: ['Público'],
        summary: 'Funcionalidades disponibles con precio',
        response: {
          200: z.array(
            z.object({
              code: z.string(),
              name: z.string(),
              description: z.string().nullable(),
              priceMonthly: z.number(),
              sortOrder: z.number().int()
            })
          )
        }
      }
    },
    async () => listPublicFeatures()
  );

  app.get(
    '/public/pricing',
    {
      schema: {
        tags: ['Público'],
        summary: 'Precios, setup y regla del 50% en la tercera funcionalidad',
        response: {
          200: z.object({
            features: z.array(
              z.object({
                code: z.string(),
                name: z.string(),
                description: z.string().nullable(),
                priceMonthly: z.number(),
                sortOrder: z.number().int()
              })
            ),
            setup: z.object({
              withStore: z.number(),
              withoutStore: z.number()
            }),
            thirdFeatureDiscountPct: z.number(),
            updatedAt: z.string()
          })
        }
      }
    },
    async () => getPublicPricing()
  );

  app.get(
    '/public/resolve',
    {
      schema: {
        tags: ['Público'],
        summary: 'Resolver el comercio a partir del dominio de la tienda',
        querystring: z.object({ host: z.string().trim().min(3).max(253) }),
        response: {
          200: z.object({
            tenantId: z.string(),
            slug: z.string(),
            name: z.string(),
            primaryDomain: z.string().nullable(),
            features: z.array(z.string())
          }),
          404: errorResponseSchema
        }
      }
    },
    async (request) => {
      const host = normalizeHostname(request.query.host);
      return resolveStoreByHost(host);
    }
  );

  app.get(
    '/public/stores/:slug/config',
    {
      schema: {
        tags: ['Público'],
        summary: 'Configuración pública de una tienda por slug',
        params: z.object({ slug: z.string().trim().min(1).max(80) }),
        response: { 200: storeConfigSchema, 404: errorResponseSchema }
      }
    },
    async (request) => getStoreConfigBySlug(request.params.slug)
  );

  app.get(
    '/public/stores/by-host/config',
    {
      schema: {
        tags: ['Público'],
        summary: 'Configuración pública de una tienda por dominio',
        querystring: z.object({ host: z.string().trim().min(3).max(253) }),
        response: { 200: storeConfigSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const host = normalizeHostname(request.query.host);
      return getStoreConfigByHost(host);
    }
  );

  app.get(
    '/store/:slug/config',
    {
      schema: {
        tags: ['Público'],
        summary: 'Alias de configuración de tienda',
        params: z.object({ slug: z.string().trim().min(1).max(80) }),
        response: { 200: storeConfigSchema, 404: errorResponseSchema }
      }
    },
    async (request) => getStoreConfigBySlug(request.params.slug)
  );
};
