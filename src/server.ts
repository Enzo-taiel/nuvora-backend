import { buildApp } from './app.js';
import { env } from './config/env.js';
import { closePool } from './db/pool.js';
import { cleanupExpiredTokens } from './modules/auth/auth.service.js';

const app = await buildApp();

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'cerrando servidor');
  try {
    await app.close();
    await closePool();
  } finally {
    process.exit(0);
  }
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(`NUVORA API escuchando en http://${env.HOST}:${env.PORT}`);
  if (env.ENABLE_DOCS) {
    app.log.info(`Documentación: http://${env.HOST}:${env.PORT}/docs`);
  }

  // Limpieza periódica de tokens vencidos (cada 6 horas).
  const interval = setInterval(
    () => {
      cleanupExpiredTokens().catch((error) => {
        app.log.error({ error }, 'falló la limpieza de tokens');
      });
    },
    6 * 60 * 60 * 1000
  );
  interval.unref();
} catch (error) {
  app.log.error({ error }, 'no se pudo iniciar el servidor');
  process.exit(1);
}
