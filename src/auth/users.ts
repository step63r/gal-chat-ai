import { creditConfig } from '../config/credits';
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

/**
 * メール認証が済んだアドレスのユーザを返す。いなければ作って、無償配布する。
 * 無償配布の冪等キーは「正規化したメールアドレス」のハッシュなので、
 * 別名（+タグや Gmail のドット違い）や、退会後の再登録では2回目を配らない。
 */
export const findOrCreateUser = async (db: D1Database, email: string, now: number): Promise<UserRecord> => {
  const existing = await findByEmail(db, email);
  if (existing) return existing;

  const id = crypto.randomUUID();
  const grantRef = await sha256Hex(grantKey(email));
  try {
    await db.batch([
      db.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).bind(id, email, now),
      db
        .prepare(`INSERT INTO auth_identities (provider, subject, user_id, created_at) VALUES ('email', ?, ?, ?)`)
        .bind(email, id, now),
      db.prepare(`INSERT INTO credit_balances (user_id, balance) VALUES (?, 0)`).bind(id),
      // 既に配布済みのキーなら何もしない（OR IGNORE）。次の文は「この新しいユーザに配った行があるとき」だけ残高を増やす
      db
        .prepare(
          `INSERT OR IGNORE INTO credit_ledger (user_id, delta, reason, ref, created_at)
           VALUES (?, ?, 'signup_grant', ?, ?)`,
        )
        .bind(id, creditConfig.signupGrant, grantRef, now),
      db
        .prepare(
          `UPDATE credit_balances SET balance = balance + ?1
            WHERE user_id = ?2
              AND EXISTS (SELECT 1 FROM credit_ledger WHERE reason = 'signup_grant' AND ref = ?3 AND user_id = ?2)`,
        )
        .bind(creditConfig.signupGrant, id, grantRef),
    ]);
  } catch (err) {
    // 同じアドレスで同時に登録された場合は、メールアドレスの UNIQUE 制約で負けた側がここに来る
    const raced = await findByEmail(db, email);
    if (raced) return raced;
    throw err;
  }
  return { id, email, role: 'user', status: 'active' };
};
