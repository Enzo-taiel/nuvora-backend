import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/AppError.js';
import {
  emailSchema,
  errorResponseSchema,
  strongPasswordSchema,
  successSchema
} from '../../schemas/common.js';
import { publicUserSchema, tokenPairSchema } from '../../schemas/identity.js';
import { getActiveFeatureCodes } from '../features/features.service.js';
import { findUserById, mapUser } from '../users/users.service.js';
import {
  acceptInvite,
  changePassword,
  createPasswordReset,
  login,
  logout,
  refreshSession,
  registerUser,
  resetPassword,
  type SessionContext
} from './auth.service.js';

function sessionFrom(request: {
  ip: string;
  headers: Record<string, string | string[] | undefined>;
}): SessionContext {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 500) : null
  };
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/auth/register',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Auth'],
        summary: 'Crear una cuenta de owner (autoservicio)',
        description:
          'Crea la cuenta del usuario con rol owner. El comercio se configura después con POST /onboarding/business.',
        body: z.object({
          fullName: z.string().trim().min(2).max(120),
          email: emailSchema,
          password: strongPasswordSchema
        }),
        response: {
          201: tokenPairSchema,
          409: errorResponseSchema
        }
      }
    },
    async (request, reply) => {
      const tokens = await registerUser({
        fullName: request.body.fullName,
        email: request.body.email,
        password: request.body.password,
        session: sessionFrom(request)
      });
      reply.code(201);
      return tokens;
    }
  );

  app.post(
    '/auth/login',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['Auth'],
        summary: 'Iniciar sesión (staff de NUVORA o de un comercio)',
        body: z.object({
          email: emailSchema,
          password: z.string().min(1)
        }),
        response: {
          200: tokenPairSchema,
          401: errorResponseSchema,
          403: errorResponseSchema
        }
      }
    },
    async (request) => {
      return login(request.body.email, request.body.password, sessionFrom(request));
    }
  );

  app.post(
    '/auth/refresh',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['Auth'],
        summary: 'Rotar el refresh token y emitir un nuevo access token',
        body: z.object({ refreshToken: z.string().min(10) }),
        response: { 200: tokenPairSchema, 401: errorResponseSchema }
      }
    },
    async (request) => {
      return refreshSession(request.body.refreshToken, sessionFrom(request));
    }
  );

  app.post(
    '/auth/logout',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Revocar un refresh token',
        body: z.object({ refreshToken: z.string().min(10) }),
        response: { 200: successSchema }
      }
    },
    async (request) => {
      await logout(request.body.refreshToken);
      return { success: true as const };
    }
  );

  app.get(
    '/auth/me',
    {
      preHandler: [app.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Datos del usuario autenticado y funcionalidades activas',
        security: [{ bearerAuth: [] }],
        response: {
          200: z.object({
            user: publicUserSchema,
            features: z.array(z.string()),
            scope: z.enum(['platform', 'tenant'])
          })
        }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();

      const user = await findUserById(auth.userId);
      if (!user || user.status !== 'active') {
        throw AppError.unauthorized('La cuenta ya no está disponible');
      }

      const features = auth.tenantId ? await getActiveFeatureCodes(auth.tenantId) : [];

      return {
        user: mapUser(user),
        features,
        scope: auth.role === 'superadmin' ? ('platform' as const) : ('tenant' as const)
      };
    }
  );

  app.post(
    '/auth/accept-invite',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['Auth'],
        summary: 'Aceptar una invitación y definir la contraseña',
        body: z.object({
          token: z.string().min(10),
          password: strongPasswordSchema
        }),
        response: { 200: tokenPairSchema, 400: errorResponseSchema }
      }
    },
    async (request) => {
      return acceptInvite(request.body.token, request.body.password, sessionFrom(request));
    }
  );

  app.post(
    '/auth/change-password',
    {
      preHandler: [app.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Cambiar la contraseña (revoca todas las sesiones)',
        security: [{ bearerAuth: [] }],
        body: z.object({
          currentPassword: z.string().min(1),
          newPassword: strongPasswordSchema
        }),
        response: { 200: successSchema, 400: errorResponseSchema }
      }
    },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw AppError.unauthorized();
      await changePassword(auth.userId, request.body.currentPassword, request.body.newPassword);
      return { success: true as const };
    }
  );

  app.post(
    '/auth/forgot-password',
    {
      config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
      schema: {
        tags: ['Auth'],
        summary: 'Solicitar recuperación de contraseña',
        description:
          'Siempre responde 200 para no filtrar si el email existe. En desarrollo, con EXPOSE_AUTH_TOKENS=true, devuelve el token.',
        body: z.object({ email: emailSchema }),
        response: {
          200: z.object({
            success: z.literal(true),
            resetToken: z.string().optional()
          })
        }
      }
    },
    async (request) => {
      const token = await createPasswordReset(request.body.email, null, request.ip);
      return {
        success: true as const,
        ...(env.EXPOSE_AUTH_TOKENS && token ? { resetToken: token } : {})
      };
    }
  );

  app.post(
    '/auth/reset-password',
    {
      config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
      schema: {
        tags: ['Auth'],
        summary: 'Definir una nueva contraseña con un token de recuperación',
        body: z.object({
          token: z.string().min(10),
          password: strongPasswordSchema
        }),
        response: { 200: successSchema, 400: errorResponseSchema }
      }
    },
    async (request) => {
      await resetPassword(request.body.token, request.body.password);
      return { success: true as const };
    }
  );
};
