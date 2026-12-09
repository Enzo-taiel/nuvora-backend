import { env } from '../config/env.js';
import { pool } from './pool.js';
import { runMigrations } from './migrate.js';

if (env.NODE_ENV === 'production') {
  throw new Error('db:reset no está permitido en producción');
}

try {
  console.log('[reset] borrando esquema public...');
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('CREATE SCHEMA public');
  const applied = await runMigrations(pool);
  console.log(`[reset] listo, ${applied.length} migración(es) aplicada(s)`);
} catch (error) {
  console.error('[reset] error:', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
