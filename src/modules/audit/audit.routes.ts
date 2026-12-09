import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { paginationQuerySchema, uuidSchema } from '../../schemas/common.js';
import { listAuditLogs } from './audit.service.js';

const auditSchema = z.object({
  id: z.number().int(),
  actorUserId: z.string().nullable(),
  actorEmail: z.string().nullable(),
  tenantId: z.string().nullable(),
  tenantName: z.string().nullable(),
  action: z.string(),
  entity: z.string(),
  entityId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  createdAt: z.string().nullable()
});

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/audit',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Auditoría'],
        summary: 'Consultar el registro de auditoría',
        security: [{ bearerAuth: [] }],
        querystring: paginationQuerySchema.extend({
          tenantId: uuidSchema.optional(),
          action: z.string().trim().max(80).optional(),
          entity: z.string().trim().max(80).optional(),
          from: z.string().date().optional(),
          to: z.string().date().optional()
        }),
        response: {
          200: z.object({
            data: z.array(auditSchema),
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
      return listAuditLogs(request.query);
    }
  );
};
