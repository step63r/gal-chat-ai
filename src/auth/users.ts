import { type Attribution, NO_ATTRIBUTION } from '../config/attribution';
import { authConfig } from '../config/auth';
import { creditConfig } from '../config/credits';
import { expiresAtFor } from '../credits/expiry';
import { sha256Hex } from '../lib/crypto';
import { grantKey } from './email';

export type Role = 'user' | 'admin';

export interface UserRecord {
  id: string;
  email: string;
  role: Role;
  status: 'active' | 'suspended';
}

const findByEmail = (db: D1Database, email: string) =>
  db.prepare(`SELECT id, email, role, status FROM users WHERE email = ?`).bind(email).first<UserRecord>();

/** 本人確認（リンクを開いたこと）が済んだ時点で記録する、規約への同意と年齢の確認 */
export interface Consent {
  termsVersion: string;
}

const recordConsent = (db: D1Database, userId: string, consent: Consent, now: number) =>
  db
    .prepare(`UPDATE users SET terms_version = ?1, terms_agreed_at = ?2, age_confirmed_at = ?2 WHERE id = ?3`)
    .bind(consent.termsVersion, now, userId)
    .run();

export interface FindOrCreateResult {
  user: UserRecord;
  created: boolean;
  /** このリクエストで無償配布したか */
  granted: boolean;
}

/**
 * メール認証が済んだアドレスのユーザを返す。いなければ作って、無償配布する。
 * 無償配布の冪等キーは「正規化したメールアドレス」のハッシュなので、
 * 別名（+タグや Gmail のドット違い）や、退会後の再登録では2回目を配らない。
 * 同じ IP から24時間に配布できるアカウント数にも上限がある。超えた場合もアカウントは作る。
 * 規約への同意と年齢の確認は、新しいユーザなら作成と同じ batch で、既存のユーザなら更新で記録する。
 * 流入元は登録のきっかけなので、新しいユーザにだけ記録する。
 */
export const findOrCreateUser = async (
  db: D1Database,
  email: string,
  ipHash: string,
  now: number,
  consent: Consent,
  attribution: Attribution = NO_ATTRIBUTION,
): Promise<FindOrCreateResult> => {
  const existing = await findByEmail(db, email);
  if (existing) {
    await recordConsent(db, existing.id, consent, now);
    return { user: existing, created: false, granted: false };
  }

  const id = crypto.randomUUID();
  const grantRef = await sha256Hex(grantKey(email));
  const ipLimit = authConfig.signupGrantIpLimit;
  let results: D1Result[];
  try {
    results = await db.batch([
      db
        .prepare(
          `INSERT INTO users (id, email, created_at, terms_version, terms_agreed_at, age_confirmed_at,
                              signup_source, signup_campaign)
           VALUES (?1, ?2, ?3, ?4, ?3, ?3, ?5, ?6)`,
        )
        .bind(id, email, now, consent.termsVersion, attribution.source, attribution.campaign),
      db
        .prepare(`INSERT INTO auth_identities (provider, subject, user_id, created_at) VALUES ('email', ?, ?, ?)`)
        .bind(email, id, now),
      db.prepare(`INSERT INTO credit_balances (user_id, balance) VALUES (?, 0)`).bind(id),
      // 既に配布済みのキーなら何もしない（OR IGNORE）。同じ IP の配布数が上限なら行を作らない。
      // 後続の文は「この新しいユーザに配った行があるとき」だけ動く（D1 では一致しない文がエラーにならないため）
      db
        .prepare(
          `INSERT OR IGNORE INTO credit_ledger (user_id, delta, reason, ref, created_at)
           SELECT ?1, ?2, 'signup_grant', ?3, ?4
            WHERE (SELECT COUNT(*) FROM signup_grant_ips WHERE ip_hash = ?5 AND created_at > ?6) < ?7`,
        )
        .bind(id, creditConfig.signupGrant, grantRef, now, ipHash, now - ipLimit.windowMs, ipLimit.max),
      db
        .prepare(
          `UPDATE credit_balances SET balance = balance + ?1
            WHERE user_id = ?2
              AND EXISTS (SELECT 1 FROM credit_ledger WHERE reason = 'signup_grant' AND ref = ?3 AND user_id = ?2)`,
        )
        .bind(creditConfig.signupGrant, id, grantRef),
      db
        .prepare(
          `INSERT INTO signup_grant_ips (ip_hash, user_id, created_at)
           SELECT ?1, ?2, ?3
            WHERE EXISTS (SELECT 1 FROM credit_ledger WHERE reason = 'signup_grant' AND ref = ?4 AND user_id = ?2)`,
        )
        .bind(ipHash, id, now, grantRef),
      // 無償のクレジットも、購入した分と同じ期限のロットにする（docs/design/m9c-credit-expiry.md 0章 #1）
      db
        .prepare(
          `INSERT INTO credit_lots (id, user_id, source, granted, remaining, expires_at, created_at)
           SELECT 'signup:' || ?1, ?1, 'signup_grant', ?2, ?2, ?3, ?4
            WHERE EXISTS (SELECT 1 FROM credit_ledger WHERE reason = 'signup_grant' AND ref = ?5 AND user_id = ?1)`,
        )
        .bind(id, creditConfig.signupGrant, expiresAtFor(now), now, grantRef),
    ]);
  } catch (err) {
    // 同じアドレスで同時に登録された場合は、メールアドレスの UNIQUE 制約で負けた側がここに来る
    const raced = await findByEmail(db, email);
    if (raced) {
      await recordConsent(db, raced.id, consent, now);
      return { user: raced, created: false, granted: false };
    }
    throw err;
  }
  const granted = results[3]?.meta.changes === 1;
  return { user: { id, email, role: 'user', status: 'active' }, created: true, granted };
};
