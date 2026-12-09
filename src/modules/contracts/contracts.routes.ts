import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../lib/AppError.js';
import { errorResponseSchema, uuidSchema } from '../../schemas/common.js';
import {
  CONTRACT_STATUSES,
  createContract,
  getContractById,
  getLiveContractForTenant,
  listContractsForTenant,
  markSetupFeePaid,
  updateContract
} from './contracts.service.js';

const contractItemSchema = z.object({
  id: z.string(),
  featureId: z.string(),
  code: z.string(),
  name: z.string(),
  priceMonthly: z.number(),
  discountPct: z.number(),
  finalPrice: z.number(),
  status: z.enum(['active', 'cancelled']),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable()
});

const contractSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  contractNumber: z.string(),
  status: z.enum(CONTRACT_STATUSES),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  trialEndsAt: z.string().nullable(),
  setupFee: z.number(),
  setupFeeWaived: z.boolean(),
  setupFeePaidAt: z.string().nullable(),
  billingCycle: z.enum(['monthly', 'yearly']),
  notes: z.string().nullable(),
  monthlyTotal: z.number(),
  items: z.array(contractItemSchema),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable()
});

export const contractsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/contracts/current',
    {
      preHandler: [app.authenticate, app.requireTenantRole(['owner', 'admin', 'staff'])],
      schema: {
        tags: ['Contratos'],
        summary: 'Contrato vigente del comercio propio',
        security: [{ bearerAuth: [] }],
        response: { 200: contractSchema.nullable() }
      }
    },
    async (request) => {
      const tenantId = request.auth?.tenantId;
      if (!tenantId) throw AppError.forbidden('Este recurso requiere un comercio');
      return getLiveContractForTenant(tenantId);
    }
  );

  app.get(
    '/tenants/:id/contracts',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Contratos'],
        summary: 'Historial de contratos de un comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 200: z.array(contractSchema) }
      }
    },
    async (request) => {
      return listContractsForTenant(request.params.id);
    }
  );

  app.post(
    '/tenants/:id/contracts',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Contratos'],
        summary: 'Crear un contrato para el comercio',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z.object({
          featureCodes: z.array(z.string().trim().min(1)).min(1),
          status: z.enum(['draft', 'trial', 'active']).optional(),
          startedAt: z.string().date().nullable().optional(),
          trialEndsAt: z.string().datetime().nullable().optional(),
          setupFeeWaived: z.boolean().optional(),
          notes: z.string().trim().max(2000).nullable().optional()
        }),
        response: { 201: contractSchema, 409: errorResponseSchema }
      }
    },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();

      const contract = await createContract({
        tenantId: request.params.id,
        featureCodes: request.body.featureCodes,
        status: request.body.status,
        startedAt: request.body.startedAt ?? null,
        trialEndsAt: request.body.trialEndsAt ?? null,
        setupFeeWaived: request.body.setupFeeWaived,
        notes: request.body.notes ?? null,
        actorUserId: auth.userId,
        ip: request.ip
      });

      reply.code(201);
      return contract;
    }
  );

  app.get(
    '/contracts/:id',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Contratos'],
        summary: 'Detalle de un contrato',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 200: contractSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const contract = await getContractById(request.params.id);
      if (!contract) throw AppError.notFound('Contrato no encontrado');
      return contract;
    }
  );

  app.patch(
    '/contracts/:id',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Contratos'],
        summary: 'Actualizar estado, fechas o funcionalidades del contrato',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z
          .object({
            status: z.enum(CONTRACT_STATUSES).optional(),
            startedAt: z.string().date().nullable().optional(),
            endedAt: z.string().date().nullable().optional(),
            setupFeeWaived: z.boolean().optional(),
            setupFeePaid: z.boolean().optional(),
            notes: z.string().trim().max(2000).nullable().optional(),
            featureCodes: z.array(z.string().trim().min(1)).min(1).optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: contractSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return updateContract(request.params.id, request.body, auth.userId, request.ip);
    }
  );

  app.post(
    '/contracts/:id/setup-fee',
    {
      preHandler: [app.authenticate, app.requireSuperadmin],
      schema: {
        tags: ['Contratos'],
        summary: 'Marcar el setup como cobrado o pendiente',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z.object({ paid: z.boolean() }),
        response: { 200: contractSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      return markSetupFeePaid(request.params.id, request.body.paid, auth.userId, request.ip);
    }
  );
};
