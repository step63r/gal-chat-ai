import { authConfig } from '../config/auth';
import { randomToken, sha256Hex } from '../lib/crypto';

/**
 * ログイン用トークンを発行する。同じメールアドレスへの発行が上限に達していれば null。
 * 件数の確認と INSERT を1つの文で行い、同時に要求されても上限を超えないようにしている。
 */
export const issueLoginToken = async (db: D1Database, email: string, now: number): Promise<string | null> => {
  const token = randomToken();
  const { max, windowMs } = authConfig.loginLinkLimit;
  const res = await db
    .prepare(
      `INSERT INTO login_tokens (token_hash, email, expires_at, created_at)
       SELECT ?1, ?2, ?3, ?4
        WHERE (SELECT COUNT(*) FROM login_tokens WHERE email = ?2 AND created_at > ?5) < ?6`,
    )
    .bind(await sha256Hex(token), email, now + authConfig.loginTokenTtlMs, now, now - windowMs, max)
    .run();
  return res.meta.changes === 1 ? token : null;
};

/** トークンを消費してメールアドレスを返す。未使用・期限内でなければ null。1つの文で消費するので二重使用できない */
export const consumeLoginToken = async (db: D1Database, token: string, now: number): Promise<string | null> => {
  const row = await db
    .prepare(
      `UPDATE login_tokens SET used_at = ?1
        WHERE token_hash = ?2 AND used_at IS NULL AND expires_at > ?1
        RETURNING email`,
    )
    .bind(now, await sha256Hex(token))
    .first<{ email: string }>();
  return row?.email ?? null;
};
