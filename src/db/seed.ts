import { env } from '../config/env.js';
import { hashPassword } from '../lib/password.js';
import { pool } from './pool.js';

const email = env.SEED_SUPERADMIN_EMAIL?.trim().toLowerCase();
const password = env.SEED_SUPERADMIN_PASSWORD;
const fullName = env.SEED_SUPERADMIN_NAME;

if (!email || !password) {
  console.warn(
    '[seed] SEED_SUPERADMIN_EMAIL y SEED_SUPERADMIN_PASSWORD no están definidos; no se creó el superadmin'
  );
} else {
  try {
    const existing = await pool.query('SELECT id FROM users WHERE lower(email) = $1', [email]);

    if (existing.rowCount && existing.rowCount > 0) {
      console.log(`[seed] el superadmin ${email} ya existe, no se modifica`);
    } else {
      const passwordHash = await hashPassword(password);
      const inserted = await pool.query(
        `INSERT INTO users (tenant_id, email, password_hash, full_name, role, status)
         VALUES (NULL, $1, $2, $3, 'superadmin', 'active')
         RETURNING id, email`,
        [email, passwordHash, fullName]
      );

      console.log(
        `[seed] superadmin creado: ${inserted.rows[0]?.email} (id ${inserted.rows[0]?.id})`
      );
    }
  } catch (error) {
    console.error('[seed] error:', error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
