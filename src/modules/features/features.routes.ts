import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../lib/AppError.js';
import { errorResponseSchema, uuidSchema } from '../../schemas/common.js';
import {
  listFeatures,
  mapFeature,
  updateFeature
} from './features.service.js';

const featureSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  priceMonthly: z.number(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable()
});

export const featuresRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/features',
    {
      schema: {
        tags: ['Funcionalidades'],
        summary: 'Listar funcionalidades activas con su precio',
        response: { 200: z.array(featureSchema) }
      }
    },
    async () => {
      const rows = await listFeatures();
      return rows.map(mapFeature);
    }
  );

  app.get(
    '/features/all',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Funcionalidades'],
        summary: 'Listar todas las funcionalidades, incluidas las inactivas',
        security: [{ bearerAuth: [] }],
        response: { 200: z.array(featureSchema) }
      }
    },
    async () => {
      const rows = await listFeatures(undefined, true);
      return rows.map(mapFeature);
    }
  );

  app.patch(
    '/features/:id',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Funcionalidades'],
        summary: 'Actualizar nombre, descripción, precio o estado',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z
          .object({
            name: z.string().trim().min(1).max(120).optional(),
            description: z.string().trim().max(1000).nullable().optional(),
            priceMonthly: z.number().min(0).max(100_000_000).optional(),
            isActive: z.boolean().optional(),
            sortOrder: z.number().int().min(0).max(10_000).optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: featureSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return updateFeature(request.params.id, request.body, auth.userId, request.ip);
    }
  );
};
