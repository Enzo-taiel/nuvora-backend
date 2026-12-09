import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { generateOpaqueToken, hashToken } from '../../lib/tokens.js';
import type { PublicUser } from '../users/users.service.js';
import { findUserByEmail, findUserById, mapUser, type UserRow } from '../users/users.service.js';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: PublicUser;
}

export interface SessionContext {
  userAgent: string | null;
  ip: string | null;
}

const ACCESS_TTL_SECONDS = parseTtlToSeconds(env.ACCESS_TOKEN_TTL);
const REFRESH_TTL_DAYS = env.REFRESH_TOKEN_TTL_DAYS;

function parseTtlToSeconds(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value.trim());
  if (!match) return 900;
  const amount = Number(match[1]);
  const unit = match[2];
  switch (unit) {
    case 's':
      return amount;
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 3600;
    case 'd':
      return amount * 86400;
    default:
      return 900;
  }
}

function audienceFor(user: UserRow): 'platform' | 'tenant' {
  return user.role === 'superadmin' ? 'platform' : 'tenant';
}

export async function issueTokens(
  user: UserRow,
  session: SessionContext,
  client: Pick<PoolClient, 'query'> = pool
): Promise<TokenPair> {
  const audience = audienceFor(user);
  const accessToken = await buildAccessToken(user, audience);
  const refreshToken = generateOpaqueToken(48);

  await client.query(
    `INSERT INTO user_refresh_tokens
       (user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, now() + ($3 || ' days')::interval, $4, $5)`,
    [
      user.id,
      hashToken(refreshToken),
      String(REFRESH_TTL_DAYS),
      session.userAgent,
      session.ip
    ]
  );

  return {
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TTL_SECONDS,
    user: mapUser(user)
  };
}

async function buildAccessToken(
  user: UserRow,
  audience: 'platform' | 'tenant'
): Promise<string> {
  // Importamos app aquí para evitar un ciclo de imports con los hooks de auth.
  const { signAccessToken } = await import('./auth.tokens.js');
  return signAccessToken(
    {
      sub: user.id,
      aud: audience,
      type: 'access',
      role: user.role,
      tenantId: user.tenant_id,
      email: user.email
    },
    ACCESS_TTL_SECONDS
  );
}

export async function login(
  email: string,
  password: string,
  session: SessionContext
): Promise<TokenPair> {
  const user = await findUserByEmail(email);

  // Mensaje uniforme para no filtrar qué emails existen.
  if (!user) {
    throw AppError.unauthorized('Email o contraseña incorrectos');
  }

  if (user.status === 'disabled') {
    throw AppError.forbidden('La cuenta está deshabilitada');
  }

  if (user.status === 'invited') {
    throw AppError.forbidden('La cuenta todavía no aceptó la invitación');
  }

  const valid = await verifyPassword(user.password_hash, password);
  if (!valid) {
    throw AppError.unauthorized('Email o contraseña incorrectos');
  }

  await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);

  return issueTokens(user, session);
}

export interface RegisterInput {
  fullName: string;
  email: string;
  password: string;
  session: SessionContext;
}

/**
 * Registro público de un owner. La cuenta se crea sin comercio; el alta del
 * negocio se completa después con `POST /onboarding/business`.
 */
export async function registerUser(input: RegisterInput): Promise<TokenPair> {
  const email = input.email.trim().toLowerCase();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query('SELECT 1 FROM users WHERE lower(email) = $1', [
      email
    ]);
    if (existing.rowCount && existing.rowCount > 0) {
      throw AppError.conflict('Ya existe una cuenta con ese email');
    }

    const passwordHash = await hashPassword(input.password);
    const { rows } = await client.query<UserRow>(
      `INSERT INTO users
         (tenant_id, email, password_hash, full_name, role, status, last_login_at)
       VALUES (NULL, $1, $2, $3, 'owner', 'active', now())
       RETURNING *`,
      [email, passwordHash, input.fullName]
    );

    const user = rows[0];
    if (!user) throw new Error('No se pudo crear el usuario');

    await recordAudit(client, {
      actorUserId: user.id,
      tenantId: null,
      action: 'auth.registered',
      entity: 'user',
      entityId: user.id,
      metadata: { email },
      ip: input.session.ip
    });

    const tokens = await issueTokens(user, input.session, client);
    await client.query('COMMIT');
    return tokens;
  } catch (error) {
    await client.query('ROLLBACK');
    // Carrera entre dos registros simultáneos con el mismo email.
    if ((error as { code?: string }).code === '23505') {
      throw AppError.conflict('Ya existe una cuenta con ese email');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function refreshSession(
  refreshToken: string,
  session: SessionContext
): Promise<TokenPair> {
  const tokenHash = hashToken(refreshToken);
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    revoked_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT id, user_id, revoked_at, expires_at
     FROM user_refresh_tokens
     WHERE token_hash = $1`,
    [tokenHash]
  );

  const stored = rows[0];
  if (!stored) throw AppError.unauthorized('Refresh token inválido');
  if (stored.revoked_at) throw AppError.unauthorized('Refresh token revocado');
  if (new Date(stored.expires_at).getTime() < Date.now()) {
    throw AppError.unauthorized('Refresh token expirado');
  }

  const user = await findUserById(stored.user_id);
  if (!user || user.status !== 'active') {
    throw AppError.unauthorized('La cuenta ya no está disponible');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Rotación: el token usado se revoca y se emite uno nuevo.
    const revoked = await client.query(
      `UPDATE user_refresh_tokens
       SET revoked_at = now()
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [stored.id]
    );
    if (!revoked.rowCount) {
      throw AppError.unauthorized('Refresh token ya utilizado');
    }

    const pair = await issueTokens(user, session, client);
    await client.query('COMMIT');
    return pair;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function logout(refreshToken: string): Promise<void> {
  await pool.query(
    `UPDATE user_refresh_tokens
     SET revoked_at = now()
     WHERE token_hash = $1 AND revoked_at IS NULL`,
    [hashToken(refreshToken)]
  );
}

export async function acceptInvite(
  token: string,
  password: string,
  session: SessionContext
): Promise<TokenPair> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      used_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, used_at
       FROM user_tokens
       WHERE token_hash = $1 AND type = 'invite'
       FOR UPDATE`,
      [hashToken(token)]
    );

    const invite = rows[0];
    if (!invite) throw AppError.badRequest('Invitación inválida');
    if (invite.used_at) throw AppError.badRequest('La invitación ya fue utilizada');
    if (new Date(invite.expires_at).getTime() < Date.now()) {
      throw AppError.badRequest('La invitación expiró');
    }

    const passwordHash = await hashPassword(password);
    const { rows: userRows } = await client.query<UserRow>(
      `UPDATE users
       SET password_hash = $2, status = 'active'
       WHERE id = $1
       RETURNING *`,
      [invite.user_id, passwordHash]
    );

    const user = userRows[0];
    if (!user) throw AppError.notFound('Usuario no encontrado');

    await client.query('UPDATE user_tokens SET used_at = now() WHERE id = $1', [invite.id]);

    const pair = await issueTokens(user, session, client);

    await recordAudit(client, {
      actorUserId: user.id,
      tenantId: user.tenant_id,
      action: 'auth.invite_accepted',
      entity: 'user',
      entityId: user.id,
      ip: session.ip
    });

    await client.query('COMMIT');
    return pair;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = await findUserById(userId);
  if (!user) throw AppError.notFound('Usuario no encontrado');

  const valid = await verifyPassword(user.password_hash, currentPassword);
  if (!valid) throw AppError.badRequest('La contraseña actual no es correcta');

  const passwordHash = await hashPassword(newPassword);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      userId,
      passwordHash
    ]);
    // Cierra todas las sesiones al cambiar la contraseña.
    await client.query(
      `UPDATE user_refresh_tokens SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * El superadmin puede generar un link de recuperación sin exponer el email.
 * En producción el token se envía por email; en desarrollo se devuelve.
 */
export async function createPasswordReset(
  email: string,
  actorUserId: string | null,
  ip: string | null
): Promise<string | null> {
  const user = await findUserByEmail(email);
  if (!user) return null;

  const token = generateOpaqueToken(32);
  await pool.query(
    `INSERT INTO user_tokens (user_id, type, token_hash, expires_at)
     VALUES ($1, 'password_reset', $2, now() + interval '2 hours')`,
    [user.id, hashToken(token)]
  );

  await recordAudit(pool, {
    actorUserId,
    tenantId: user.tenant_id,
    action: 'auth.password_reset_requested',
    entity: 'user',
    entityId: user.id,
    ip
  });

  return token;
}

export async function resetPassword(
  token: string,
  newPassword: string
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      used_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, used_at
       FROM user_tokens
       WHERE token_hash = $1 AND type = 'password_reset'
       FOR UPDATE`,
      [hashToken(token)]
    );

    const reset = rows[0];
    if (!reset) throw AppError.badRequest('Token de recuperación inválido');
    if (reset.used_at) throw AppError.badRequest('El token ya fue utilizado');
    if (new Date(reset.expires_at).getTime() < Date.now()) {
      throw AppError.badRequest('El token expiró');
    }

    const passwordHash = await hashPassword(newPassword);
    await client.query(
      `UPDATE users SET password_hash = $2, status = 'active' WHERE id = $1`,
      [reset.user_id, passwordHash]
    );
    await client.query('UPDATE user_tokens SET used_at = now() WHERE id = $1', [reset.id]);
    await client.query(
      `UPDATE user_refresh_tokens SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [reset.user_id]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredTokens(): Promise<void> {
  await pool.query('DELETE FROM user_refresh_tokens WHERE expires_at < now() - interval \'7 days\'');
  await pool.query('DELETE FROM user_tokens WHERE expires_at < now() - interval \'7 days\'');
}
