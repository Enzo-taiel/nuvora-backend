import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getMetricsOverview } from './metrics.service.js';

const metricsSchema = z.object({
  tenants: z.object({
    total: z.number().int(),
    active: z.number().int(),
    suspended: z.number().int(),
    cancelled: z.number().int(),
    newThisMonth: z.number().int()
  }),
  users: z.object({
    total: z.number().int(),
    superadmins: z.number().int(),
    owners: z.number().int(),
    admins: z.number().int(),
    staff: z.number().int(),
    active: z.number().int(),
    invited: z.number().int()
  }),
  contracts: z.object({
    live: z.number().int(),
    trial: z.number().int(),
    pastDue: z.number().int(),
    cancelled: z.number().int()
  }),
  revenue: z.object({
    mrr: z.number(),
    setupPending: z.number(),
    arpu: z.number()
  }),
  featureAdoption: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      contracts: z.number().int(),
      monthlyRevenue: z.number()
    })
  ),
  growth: z.array(
    z.object({
      month: z.string(),
      tenants: z.number().int(),
      mrr: z.number()
    })
  )
});

export const metricsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/metrics/overview',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Métricas'],
        summary: 'Panel global: comercios, usuarios, MRR, adopción y crecimiento',
        security: [{ bearerAuth: [] }],
        response: { 200: metricsSchema }
      }
    },
    async () => {
      return getMetricsOverview();
    }
  );
};
