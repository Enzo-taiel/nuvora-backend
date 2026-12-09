import { pool } from './pool.js';
import { runMigrations } from './migrate.js';

try {
  const applied = await runMigrations(pool);
  if (applied.length === 0) {
    console.log('[migrate] no había migraciones pendientes');
  } else {
    console.log(`[migrate] ${applied.length} migración(es) aplicada(s)`);
  }
} catch (error) {
  console.error('[migrate] error:', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
