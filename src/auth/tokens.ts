import { authConfig } from '../config/auth';
import { type Attribution, parseAttribution } from '../config/attribution';
import { randomToken, sha256Hex } from '../lib/crypto';

export type IssueResult = { ok: true; token: string } | { ok: false; reason: 'ip_limited' | 'email_limited' };

/**
 * ログイン用トークンを発行する。同じ IP・同じメールアドレスへの発行が上限に達していれば発行しない。
 * 件数の確認と INSERT を1つの文で行い、同時に要求されても上限を超えないようにしている。
 */
export const issueLoginToken = async (
  db: D1Database,
  email: string,
  ipHash: string,
  now: number,
  /** 画面で同意した規約の版。18歳以上の確認とあわせて、呼び出し側で検証済みのもの */
  termsVersion: string,
  attribution: Attribution,
): Promise<IssueResult> => {
  const token = randomToken();
  const byEmail = authConfig.loginLinkLimit;
  const byIp = authConfig.loginLinkIpLimit;
  const res = await db
    .prepare(
      `INSERT INTO login_tokens (token_hash, email, expires_at, created_at, ip_hash, terms_version, source, campaign)
       SELECT ?1, ?2, ?3, ?4, ?5, ?10, ?11, ?12
        WHERE (SELECT COUNT(*) FROM login_tokens WHERE email = ?2 AND created_at > ?6) < ?7
          AND (SELECT COUNT(*) FROM login_tokens WHERE ip_hash = ?5 AND created_at > ?8) < ?9`,
    )
    .bind(
      await sha256Hex(token),
      email,
      now + authConfig.loginTokenTtlMs,
      now,
      ipHash,
      now - byEmail.windowMs,
      byEmail.max,
      now - byIp.windowMs,
      byIp.max,
      termsVersion,
      attribution.source,
      attribution.campaign,
    )
    .run();
  if (res.meta.changes === 1) return { ok: true, token };

  // 応答を分けるためだけの読み直し。上限の判定そのものは上の INSERT で済んでいる
  const ipCount = await db
    .prepare(`SELECT COUNT(*) AS n FROM login_tokens WHERE ip_hash = ? AND created_at > ?`)
    .bind(ipHash, now - byIp.windowMs)
    .first<{ n: number }>();
  return { ok: false, reason: (ipCount?.n ?? 0) >= byIp.max ? 'ip_limited' : 'email_limited' };
};

export interface ConsumedToken {
  email: string;
  /** 発行時に同意した規約の版 */
  termsVersion: string;
  /** 発行時に受け取った流入元 */
  attribution: Attribution;
}

/**
 * トークンを消費して、メールアドレス・同意した規約の版・流入元を返す。未使用・期限内でなければ null。
 * 1つの文で消費するので二重使用できない。同意の記録がないトークンは使えない
 */
export const consumeLoginToken = async (db: D1Database, token: string, now: number): Promise<ConsumedToken | null> => {
  const row = await db
    .prepare(
      `UPDATE login_tokens SET used_at = ?1
        WHERE token_hash = ?2 AND used_at IS NULL AND expires_at > ?1 AND terms_version IS NOT NULL
        RETURNING email, terms_version AS termsVersion, source, campaign`,
    )
    .bind(now, await sha256Hex(token))
    .first<{ email: string; termsVersion: string; source: string | null; campaign: string | null }>();
  return row && { email: row.email, termsVersion: row.termsVersion, attribution: parseAttribution(row) };
};
