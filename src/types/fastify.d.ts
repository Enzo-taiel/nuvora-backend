import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserRole } from '../modules/users/user.types.js';

type StaffAudience = 'platform' | 'tenant';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: {
      sub: string;
      aud: StaffAudience;
      type: 'access';
      role: UserRole;
      tenantId: string | null;
      email: string;
    };
    user: {
      sub: string;
      aud: StaffAudience;
      type: 'access';
      role: UserRole;
      tenantId: string | null;
      email: string;
      iat: number;
      exp: number;
    };
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: {
      userId: string;
      role: UserRole;
      tenantId: string | null;
      email: string;
    };
  }

  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireSuperadmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireTenantRole: (
      roles: UserRole[]
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireFeature: (
      code: string
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export {};
