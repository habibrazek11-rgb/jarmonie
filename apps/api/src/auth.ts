import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import type { FastifyRequest } from 'fastify';
import { can, type AuthSession, type Permission, type Role, type User, type UserSummary } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { ApiError } from './errors.js';

export const TOKEN_TTL_HOURS = 12;
/** Fréquence maximale de mise à jour de « dernière activité » d'une session. */
const TOUCH_EVERY_MS = 60_000;

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12);
}
export async function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export function secretKey(secret: string): Uint8Array {
  if (secret.length < 32) throw new Error('JWT_SECRET doit contenir au moins 32 caractères');
  return new TextEncoder().encode(secret);
}

export async function signToken(
  key: Uint8Array,
  user: { id: number; role: Role; tokenVersion: number },
  session: { id: string; expiresAt: Date },
): Promise<string> {
  return new SignJWT({ role: user.role, tv: user.tokenVersion, sid: session.id })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime(Math.floor(session.expiresAt.getTime() / 1000))
    .setIssuer('jarmonie-api')
    .sign(key);
}

export interface AuthUser extends User {
  tokenVersion: number;
  sessionId: string;
}

export function rowToUser(r: Record<string, unknown>): User {
  return {
    id: r.id as number,
    username: r.username as string,
    displayName: r.display_name as string,
    role: r.role as Role,
    active: r.active as boolean,
    permissions: (r.permissions as Permission[] | null) ?? null,
  };
}

export function rowToUserSummary(r: Record<string, any>): UserSummary {
  return {
    ...rowToUser(r),
    createdAt: new Date(r.created_at).toISOString(),
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
    openSessions: r.open_sessions ?? 0,
    salesCount: r.sales_count ?? 0,
  };
}

/** Ouvre une session de connexion côté serveur. */
export async function openSession(pool: Pool, userId: number, station: string | null, ip: string | null) {
  const { rows } = await pool.query(
    `INSERT INTO auth_sessions (user_id, station, ip, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4)) RETURNING id, created_at, expires_at`,
    [userId, station, ip, TOKEN_TTL_HOURS],
  );
  return { id: rows[0].id as string, createdAt: rows[0].created_at as Date, expiresAt: rows[0].expires_at as Date };
}

/** Ferme toutes les sessions ouvertes d'un utilisateur (mot de passe changé, compte désactivé…). */
export async function endUserSessions(db: Pool | PoolClient, userId: number, reason: 'revoquee' | 'compte_modifie') {
  await db.query(`UPDATE auth_sessions SET ended_at = now(), end_reason = $2 WHERE user_id = $1 AND ended_at IS NULL`, [userId, reason]);
}

/**
 * Vérifie le jeton, puis la session et l'utilisateur en base :
 * session fermée ou expirée, compte désactivé ou mot de passe changé → jeton refusé.
 */
export async function authenticate(req: FastifyRequest, pool: Pool, key: Uint8Array): Promise<AuthUser> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new ApiError('UNAUTHENTICATED', 'Session absente, veuillez vous reconnecter.');
  let sub: number;
  let tv: number;
  let sid: string;
  try {
    const { payload } = await jwtVerify(header.slice(7), key, { issuer: 'jarmonie-api', algorithms: ['HS256'] });
    sub = Number(payload.sub);
    tv = Number(payload.tv);
    sid = String(payload.sid ?? '');
  } catch {
    throw new ApiError('UNAUTHENTICATED', 'Session expirée, veuillez vous reconnecter.');
  }
  if (!/^[0-9a-f-]{36}$/.test(sid)) throw new ApiError('UNAUTHENTICATED', 'Session invalide, veuillez vous reconnecter.');
  const { rows } = await pool.query(
    `SELECT u.*, s.ended_at, s.expires_at > now() AS session_valid, s.last_seen_at
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = $1 AND s.user_id = $2`,
    [sid, sub],
  );
  const row = rows[0];
  if (!row || row.ended_at || !row.session_valid) {
    throw new ApiError('UNAUTHENTICATED', 'Session fermée, veuillez vous reconnecter.');
  }
  if (!row.active || row.token_version !== tv) {
    throw new ApiError('UNAUTHENTICATED', 'Session invalide, veuillez vous reconnecter.');
  }
  if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_EVERY_MS) {
    await pool.query('UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1', [sid]);
  }
  return { ...rowToUser(row), tokenVersion: row.token_version, sessionId: sid };
}

export function rowToAuthSession(r: Record<string, any>, currentId: string): AuthSession {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.display_name,
    role: r.role,
    station: r.station,
    createdAt: new Date(r.created_at).toISOString(),
    lastSeenAt: new Date(r.last_seen_at).toISOString(),
    expiresAt: new Date(r.expires_at).toISOString(),
    current: r.id === currentId,
  };
}

export function requirePermission(user: AuthUser, perm: Permission): void {
  if (!can(user, perm)) throw new ApiError('FORBIDDEN', 'Vous n’avez pas cette autorisation : demandez à un administrateur.');
}
