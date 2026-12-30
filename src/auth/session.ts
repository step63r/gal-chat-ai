import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { authConfig } from '../config/auth';
import { randomToken, sha256Hex } from '../lib/crypto';
import type { Role } from './users';

// prefix: 'host' で実際の名前は __Host-sid になる（Secure・Path=/・Domain なしをブラウザに強制させる）
const COOKIE_NAME = 'sid';

export interface SessionUser {
  id: string;
  email: string;
  role: Role;
  /** ユーザが設定した呼び名。NULL なら既定の呼び名を使う */
  userName: string | null;
}

export type AuthVariables = { user?: SessionUser };
type AuthContext = Context<{ Bindings: { DB: D1Database }; Variables: AuthVariables }>;

export const createSession = async (db: D1Database, userId: string, now: number): Promise<string> => {
  const token = randomToken();
  await db
    .prepare(`INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(await sha256Hex(token), userId, now, now + authConfig.sessionTtlMs)
    .run();
  return token;
};

export const setSessionCookie = (c: Context, token: string) =>
  setCookie(c, COOKIE_NAME, token, {
    prefix: 'host',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(authConfig.sessionTtlMs / 1000),
  });

export const revokeCurrentSession = async (c: AuthContext, now: number) => {
  const token = getCookie(c, COOKIE_NAME, 'host');
  if (token) {
    await c.env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL`)
      .bind(now, await sha256Hex(token))
      .run();
  }
  deleteCookie(c, COOKIE_NAME, { prefix: 'host', path: '/', secure: true });
};

/** Cookie のセッションを検証し、有効なら c.var.user を設定する。権限（role）は DB の値だけを使う */
export const loadSession: MiddlewareHandler<{ Bindings: { DB: D1Database }; Variables: AuthVariables }> = async (
  c,
  next,
) => {
  const token = getCookie(c, COOKIE_NAME, 'host');
  if (token && token.length <= 128) {
    const user = await c.env.DB.prepare(
      `SELECT u.id, u.email, u.role, u.user_name AS userName
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'`,
    )
      .bind(await sha256Hex(token), Date.now())
      .first<SessionUser>();
    if (user) c.set('user', user);
  }
  await next();
};

export const requireUser: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  if (!c.var.user) return c.json({ error: 'unauthorized' }, 401);
  await next();
};

/**
 * 管理者だけを通す。role は loadSession が毎回 DB から読んだ値を使う。
 * 未ログインと一般の利用者には、管理用の API があることを知らせないよう、存在しないパスと同じ 404 を返す
 */
export const requireAdmin: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  if (c.var.user?.role !== 'admin') return c.json({ error: 'not_found' }, 404);
  await next();
};
