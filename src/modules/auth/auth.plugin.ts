import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import jwt from '@fastify/jwt';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/AppError.js';
import { getActiveFeatureCodes } from '../features/features.service.js';
import type { UserRole } from '../users/user.types.js';

export const STAFF_AUDIENCES = ['platform', 'tenant'] as const;

export async function registerAuth(app: FastifyInstance): Promise<void> {
  await app.register(jwt, {
    secret: env.JWT_SECRET,
    sign: { algorithm: 'HS256' }
  });

  const authenticate = async (request: FastifyRequest): Promise<void> => {
    try {
      await request.jwtVerify();
    } catch {
      throw AppError.unauthorized('Token inválido o expirado');
    }

    const payload = request.user;
    if (payload.type !== 'access') {
      throw AppError.unauthorized('Token inválido');
    }

    const expectedAudience = payload.role === 'superadmin' ? 'platform' : 'tenant';
    if (payload.aud !== expectedAudience) {
      throw AppError.unauthorized('Token inválido para este recurso');
    }

    request.auth = {
      userId: payload.sub,
      role: payload.role,
      tenantId: payload.tenantId,
      email: payload.email
    };
  };

  const requireSuperadmin = async (
    request: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> => {
    if (!request.auth) throw AppError.unauthorized();
    if (request.auth.role !== 'superadmin') {
      throw AppError.forbidden('Solo el superadmin puede realizar esta acción');
    }
  };

  const requireTenantRole = (roles: UserRole[]) => {
    return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
      if (!request.auth) throw AppError.unauthorized();
      if (!request.auth.tenantId) {
        throw AppError.forbidden('Este recurso requiere un comercio');
      }
      if (!roles.includes(request.auth.role)) {
        throw AppError.forbidden('Tu rol no permite realizar esta acción');
      }
    };
  };

  const requireFeature = (code: string) => {
    return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
      if (!request.auth) throw AppError.unauthorized();

      // El superadmin puede auditar todo sin contratar la funcionalidad.
      if (request.auth.role === 'superadmin') return;

      if (!request.auth.tenantId) {
        throw AppError.forbidden('Este recurso requiere un comercio');
      }

      const codes = await getActiveFeatureCodes(request.auth.tenantId);
      if (!codes.includes(code)) {
        throw AppError.featureNotContracted(code);
      }
    };
  };

  app.decorate('authenticate', authenticate);
  app.decorate('requireSuperadmin', requireSuperadmin);
  app.decorate('requireTenantRole', requireTenantRole);
  app.decorate('requireFeature', requireFeature);
}
