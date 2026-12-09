import type { Pool, PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/AppError.js';
import { recordAudit } from '../../lib/audit.js';
import { hashPassword } from '../../lib/password.js';
import { toIso } from '../../lib/serialize.js';
import { generateOpaqueToken, hashToken } from '../../lib/tokens.js';
import type { TenantUserRole, UserRole, UserStatus } from './user.types.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface UserRow {
  id: string;
  tenant_id: string | null;
  email: string;
  password_hash: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  tenantId: string | null;
  lastLoginAt: string | null;
  createdAt: string | null;
}

export interface CreateInvitedUserInput {
  tenantId: string;
  email: string;
  fullName: string;
  role: TenantUserRole;
  actorUserId: string;
  ip: string | null;
}

export interface UpdateTenantUserInput {
  email?: string;
  fullName?: string;
  role?: TenantUserRole;
  status?: UserStatus;
}

const INVITE_TTL_DAYS = 7;

export async function resendInvite(
  userId: string,
  tenantId: string,
  actorUserId: string,
  ip: string | null
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<UserRow>(
      `SELECT * FROM users
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [userId, tenantId]
    );
    const user = rows[0];
    if (!user) throw AppError.notFound('Usuario del comercio no encontrado');
    if (user.status !== 'invited') {
      throw AppError.conflict('El usuario ya aceptó la invitación o está deshabilitado');
    }

    await client.query(
      `UPDATE user_tokens
       SET used_at = now()
       WHERE user_id = $1 AND type = 'invite' AND used_at IS NULL`,
      [userId]
    );

    const inviteToken = generateOpaqueToken(32);
    await client.query(
      `INSERT INTO user_tokens (user_id, type, token_hash, expires_at)
       VALUES ($1, 'invite', $2, now() + ($3 || ' days')::interval)`,
      [userId, hashToken(inviteToken), String(INVITE_TTL_DAYS)]
    );

    await recordAudit(client, {
      actorUserId,
      tenantId,
      action: 'user.invite_resent',
      entity: 'user',
      entityId: userId,
      ip
    });

    await client.query('COMMIT');
    return inviteToken;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function mapUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    status: row.status,
    tenantId: row.tenant_id,
    lastLoginAt: toIso(row.last_login_at),
    createdAt: toIso(row.created_at)
  };
}

export async function findUserByEmail(
  email: string,
  db: Queryable = pool
): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>(
    'SELECT * FROM users WHERE lower(email) = lower($1)',
    [email]
  );
  return rows[0] ?? null;
}

export async function findUserById(
  id: string,
  db: Queryable = pool
): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function listTenantUsers(
  tenantId: string,
  db: Queryable = pool
): Promise<UserRow[]> {
  const { rows } = await db.query<UserRow>(
    `SELECT *
     FROM users
     WHERE tenant_id = $1
     ORDER BY
       CASE role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END,
       full_name`,
    [tenantId]
  );
  return rows;
}

export async function createInvitedUser(
  client: PoolClient,
  input: CreateInvitedUserInput
): Promise<{ user: PublicUser; inviteToken: string }> {
  const email = input.email.trim().toLowerCase();

  const existing = await client.query('SELECT id FROM users WHERE lower(email) = $1', [email]);
  if (existing.rowCount && existing.rowCount > 0) {
    throw AppError.conflict('Ya existe un usuario con ese email');
  }

  const placeholderPassword = generateOpaqueToken(32);
  const passwordHash = await hashPassword(placeholderPassword);

  const { rows } = await client.query<UserRow>(
    `INSERT INTO users (tenant_id, email, password_hash, full_name, role, status)
     VALUES ($1, $2, $3, $4, $5, 'invited')
     RETURNING *`,
    [input.tenantId, email, passwordHash, input.fullName, input.role]
  );

  const user = rows[0];
  if (!user) throw new Error('No se pudo crear el usuario');

  const inviteToken = generateOpaqueToken(32);
  await client.query(
    `INSERT INTO user_tokens (user_id, type, token_hash, expires_at)
     VALUES ($1, 'invite', $2, now() + ($3 || ' days')::interval)`,
    [user.id, hashToken(inviteToken), String(INVITE_TTL_DAYS)]
  );

  await recordAudit(client, {
    actorUserId: input.actorUserId,
    tenantId: input.tenantId,
    action: 'user.invited',
    entity: 'user',
    entityId: user.id,
    metadata: { email, role: input.role },
    ip: input.ip
  });

  return { user: mapUser(user), inviteToken };
}

export async function updateTenantUser(
  id: string,
  input: UpdateTenantUserInput,
  actorUserId: string,
  ip: string | null
): Promise<PublicUser> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const current = await client.query<UserRow>(
      'SELECT * FROM users WHERE id = $1 AND tenant_id IS NOT NULL FOR UPDATE',
      [id]
    );
    const currentUser = current.rows[0];
    if (!currentUser) throw AppError.notFound('Usuario del comercio no encontrado');

    if (id === actorUserId && (input.status === 'disabled' || (input.role && input.role !== 'owner'))) {
      throw AppError.badRequest('No podés deshabilitar ni quitarte el rol de owner a vos mismo');
    }

    if (currentUser.role === 'owner' && (input.role && input.role !== 'owner')) {
      const owners = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM users
         WHERE tenant_id = $1 AND role = 'owner' AND status <> 'disabled'`,
        [currentUser.tenant_id]
      );
      if (Number(owners.rows[0]?.count ?? 0) <= 1) {
        throw AppError.badRequest('El comercio debe conservar al menos un owner activo');
      }
    }

    if (
      currentUser.role === 'owner' &&
      input.status === 'disabled'
    ) {
      const owners = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM users
         WHERE tenant_id = $1 AND role = 'owner' AND status <> 'disabled'`,
        [currentUser.tenant_id]
      );
      if (Number(owners.rows[0]?.count ?? 0) <= 1) {
        throw AppError.badRequest('El comercio debe conservar al menos un owner activo');
      }
    }

    const email = input.email?.trim().toLowerCase();
    if (email && email !== currentUser.email) {
      const duplicate = await client.query(
        'SELECT id FROM users WHERE lower(email) = $1 AND id <> $2',
        [email, id]
      );
      if (duplicate.rowCount && duplicate.rowCount > 0) {
        throw AppError.conflict('Ya existe un usuario con ese email');
      }
    }

    const { rows } = await client.query<UserRow>(
      `UPDATE users
       SET email = COALESCE($2, email),
           full_name = COALESCE($3, full_name),
           role = COALESCE($4, role),
           status = COALESCE($5, status)
       WHERE id = $1
       RETURNING *`,
      [id, email ?? null, input.fullName ?? null, input.role ?? null, input.status ?? null]
    );

    const updated = rows[0];
    if (!updated) throw AppError.notFound('Usuario del comercio no encontrado');

    if (input.status === 'disabled') {
      await client.query(
        `UPDATE user_refresh_tokens
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [id]
      );
    }

    await recordAudit(client, {
      actorUserId,
      tenantId: currentUser.tenant_id,
      action: 'user.updated',
      entity: 'user',
      entityId: id,
      metadata: { changes: input },
      ip
    });

    await client.query('COMMIT');
    return mapUser(updated);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
