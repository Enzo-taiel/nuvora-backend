import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import {
  emailSchema,
  errorResponseSchema,
  paginationQuerySchema,
  uuidSchema
} from '../../schemas/common.js';
import {
  createInvitedUser,
  listTenantUsers,
  mapUser,
  resendInvite,
  updateTenantUser
} from './users.service.js';
import {
  tenantUserRoleSchema,
  userStatusSchema,
  type TenantUserRole
} from './user.types.js';

const publicUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string(),
  role: z.enum(['superadmin', 'owner', 'admin', 'staff']),
  status: z.enum(['invited', 'active', 'disabled']),
  tenantId: z.string().nullable(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string().nullable()
});

export const usersRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/users',
    {
      preHandler: [app.authenticate, app.requireTenantRole(['owner'])],
      schema: {
        tags: ['Usuarios del comercio'],
        summary: 'Listar el equipo del comercio',
        security: [{ bearerAuth: [] }],
        response: { 200: z.array(publicUserSchema) }
      }
    },
    async (request) => {
      const tenantId = request.auth?.tenantId;
      if (!tenantId) throw AppError.forbidden('Este recurso requiere un comercio');
      const users = await listTenantUsers(tenantId);
      return users.map(mapUser);
    }
  );

  app.post(
    '/users/invite',
    {
      preHandler: [app.authenticate, app.requireTenantRole(['owner'])],
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
      schema: {
        tags: ['Usuarios del comercio'],
        summary: 'Invitar a un usuario al comercio',
        security: [{ bearerAuth: [] }],
        body: z.object({
          email: emailSchema,
          fullName: z.string().trim().min(2).max(120),
          role: tenantUserRoleSchema
        }),
        response: {
          201: z.object({
            user: publicUserSchema,
            inviteToken: z.string().optional()
          }),
          409: errorResponseSchema
        }
      }
    },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth?.tenantId) throw AppError.forbidden('Este recurso requiere un comercio');

      const tenant = await pool.query<{ status: string }>(
        'SELECT status FROM tenants WHERE id = $1',
        [auth.tenantId]
      );
      if (tenant.rows[0]?.status !== 'active') {
        throw AppError.forbidden('El comercio no está activo');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await createInvitedUser(client, {
          tenantId: auth.tenantId,
          email: request.body.email,
          fullName: request.body.fullName,
          role: request.body.role as TenantUserRole,
          actorUserId: auth.userId,
          ip: request.ip
        });
        await client.query('COMMIT');

        reply.code(201);
        return {
          user: result.user,
          ...(env.EXPOSE_AUTH_TOKENS ? { inviteToken: result.inviteToken } : {})
        };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.patch(
    '/users/:id',
    {
      preHandler: [app.authenticate, app.requireTenantRole(['owner'])],
      schema: {
        tags: ['Usuarios del comercio'],
        summary: 'Actualizar rol, estado o datos de un usuario',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        body: z
          .object({
            email: emailSchema.optional(),
            fullName: z.string().trim().min(2).max(120).optional(),
            role: tenantUserRoleSchema.optional(),
            status: userStatusSchema.optional()
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: 'Enviá al menos un campo para actualizar'
          }),
        response: { 200: publicUserSchema, 400: errorResponseSchema, 404: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth?.tenantId) throw AppError.forbidden('Este recurso requiere un comercio');

      const target = await pool.query<{ tenant_id: string | null }>(
        'SELECT tenant_id FROM users WHERE id = $1',
        [request.params.id]
      );
      if (target.rows[0]?.tenant_id !== auth.tenantId) {
        throw AppError.notFound('Usuario del comercio no encontrado');
      }

      return updateTenantUser(request.params.id, request.body, auth.userId, request.ip);
    }
  );

  app.post(
    '/users/:id/resend-invite',
    {
      preHandler: [app.authenticate, app.requireTenantRole(['owner'])],
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
      schema: {
        tags: ['Usuarios del comercio'],
        summary: 'Regenerar el token de invitación',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: {
          200: z.object({
            success: z.literal(true),
            inviteToken: z.string().optional()
          }),
          409: errorResponseSchema
        }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth?.tenantId) throw AppError.forbidden('Este recurso requiere un comercio');

      const target = await pool.query<{ tenant_id: string | null }>(
        'SELECT tenant_id FROM users WHERE id = $1',
        [request.params.id]
      );
      if (target.rows[0]?.tenant_id !== auth.tenantId) {
        throw AppError.notFound('Usuario del comercio no encontrado');
      }

      const token = await resendInvite(request.params.id, auth.tenantId, auth.userId, request.ip);
      return {
        success: true as const,
        ...(env.EXPOSE_AUTH_TOKENS ? { inviteToken: token } : {})
      };
    }
  );
};
