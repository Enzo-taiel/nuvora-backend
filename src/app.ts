import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider
} from 'fastify-type-provider-zod';
import { corsOrigins, env, isProduction } from './config/env.js';
import { pool } from './db/pool.js';
import { AppError } from './lib/AppError.js';
import { registerAuth } from './modules/auth/auth.plugin.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { auditRoutes } from './modules/audit/audit.routes.js';
import { contractsRoutes } from './modules/contracts/contracts.routes.js';
import { featuresRoutes } from './modules/features/features.routes.js';
import { metricsRoutes } from './modules/metrics/metrics.routes.js';
import { publicRoutes } from './modules/public/public.routes.js';
import { tenantsRoutes } from './modules/tenants/tenants.routes.js';
import { usersRoutes } from './modules/users/users.routes.js';

export interface BuildAppOptions {
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? {
      level: env.LOG_LEVEL,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.body.password',
          'req.body.currentPassword',
          'req.body.newPassword',
          'req.body.refreshToken',
          'req.body.token',
          'res.headers["set-cookie"]'
        ],
        censor: '[redacted]'
      },
      transport: isProduction
        ? undefined
        : {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' }
          }
    },
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 1_048_576
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      // Sin Origin (curl, server-to-server) se permite.
      if (!origin) return callback(null, true);
      if (corsOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86_400
  });

  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW,
    allowList: [],
    errorResponseBuilder: (_request, context) => {
      return {
        error: {
          code: 'RATE_LIMITED',
          message: `Demasiadas solicitudes. Intentá de nuevo en ${Math.ceil(
            Number(context.ttl) / 1000
          )} segundos.`
        }
      };
    }
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'NUVORA API',
        description:
          'API de NUVORA para administrar comercios, funcionalidades contratadas, usuarios, dominios y métricas. Consumida por la web de NUVORA y por las tiendas de cada comercio.',
        version: '1.0.0',
        contact: {
          name: 'NUVORA',
          url: 'https://nuvora.com'
        }
      },
      servers: [{ url: '/api/v1', description: 'API v1' }],
      tags: [
        { name: 'Auth', description: 'Autenticación y sesiones' },
        { name: 'Comercios', description: 'Clientes de NUVORA y su configuración' },
        { name: 'Contratos', description: 'Funcionalidades contratadas y facturación' },
        { name: 'Dominios', description: 'Dominios propios de cada tienda' },
        { name: 'Funcionalidades', description: 'Catálogo de funcionalidades y precios' },
        { name: 'Usuarios del comercio', description: 'Equipo del comercio' },
        { name: 'Público', description: 'Endpoints sin autenticación para tiendas y web' },
        { name: 'Métricas', description: 'Panel global del superadmin' },
        { name: 'Auditoría', description: 'Registro de acciones administrativas' }
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT'
          }
        }
      }
    },
    transform: jsonSchemaTransform
  });

  // -------------------------------------------------------------------------
  // Errores (se registran antes de las rutas para que hereden el handler)
  // -------------------------------------------------------------------------
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: `Ruta no encontrada: ${request.method} ${request.url}`
      }
    });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {})
        }
      });
      return;
    }

    const err = error as {
      message?: string;
      statusCode?: number;
      code?: string;
      validation?: { instancePath?: string; message?: string }[];
    };

    const statusCode = err.statusCode;

    if (statusCode === 400 && 'validation' in err && err.validation) {
      reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Los datos enviados no son válidos',
          details: err.validation.map((issue) => ({
            path: issue.instancePath,
            message: issue.message
          }))
        }
      });
      return;
    }

    if (statusCode === 429) {
      reply.code(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: err.message ?? 'Demasiadas solicitudes'
        }
      });
      return;
    }

    if (err.code === '23505') {
      reply.code(409).send({
        error: {
          code: 'CONFLICT',
          message: 'Ya existe un registro con esos datos'
        }
      });
      return;
    }

    if (statusCode && statusCode >= 400 && statusCode < 500) {
      reply.code(statusCode).send({
        error: {
          code: 'BAD_REQUEST',
          message: err.message ?? 'Solicitud inválida'
        }
      });
      return;
    }

    request.log.error({ err: error }, 'unhandled error');
    reply.code(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error inesperado'
      }
    });
  });

  await registerAuth(app);

  // -------------------------------------------------------------------------
  // Salud
  // -------------------------------------------------------------------------
  app.get(
    '/health',
    {
      schema: {
        tags: ['Sistema'],
        summary: 'Estado del servicio',
        response: {
          200: z.object({
            status: z.string(),
            version: z.string(),
            uptimeSeconds: z.number()
          })
        }
      }
    },
    async () => ({
      status: 'ok',
      version: '1.0.0',
      uptimeSeconds: Math.round(process.uptime())
    })
  );

  app.get('/health/ready', async (_request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ready', database: 'ok' };
    } catch (error) {
      app.log.error({ error }, 'database readiness check failed');
      reply.code(503);
      return { status: 'unavailable', database: 'error' };
    }
  });

  // -------------------------------------------------------------------------
  // API v1
  // -------------------------------------------------------------------------
  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(featuresRoutes);
      await api.register(tenantsRoutes);
      await api.register(contractsRoutes);
      await api.register(usersRoutes);
      await api.register(metricsRoutes);
      await api.register(auditRoutes);
      await api.register(publicRoutes);
    },
    { prefix: '/api/v1' }
  );

  if (env.ENABLE_DOCS) {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: {
        docExpansion: 'list',
        deepLinking: true,
        persistAuthorization: true
      },
      staticCSP: true
    });

    app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
  }

  return app;
}
