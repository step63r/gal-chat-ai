import { budgetConfig } from '../config/budget';
import { creditConfig } from '../config/credits';
import { randomToken } from '../lib/crypto';

/**
 * クレジットの予約・確定・返却。
 *
 * 残高の変更は、必ず「台帳への追記」と同じ batch（= 1トランザクション）で行う。
 * D1 の batch は途中の文が失敗すると全体がロールバックされるが、一致しない UPDATE は失敗扱いにならない。
 * そのため、条件を満たさないときに止めたい処理は、制約違反（CHECK / UNIQUE）か、
 * 「前の文で書いた finalize_token が一致するときだけ動く」条件付きの文で表現している。
 */

export type ReserveFailure = 'duplicate' | 'busy' | 'insufficient' | 'rate_limited' | 'daily_limit';
export type ReserveResult = { ok: true; charged: number } | { ok: false; reason: ReserveFailure };

export interface ReserveParams {
  requestId: string;
  userId: string;
  isAdmin: boolean;
  now: number;
}

export interface CompleteParams {
  requestId: string;
  stopReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  now: number;
}

/** 予約を確定する（消費）。予約中でなければ何もせず false を返す */
export const completeChat = async (db: D1Database, p: CompleteParams): Promise<boolean> => {
  const res = await db
    .prepare(
      `UPDATE chat_requests
          SET status = 'completed', finalize_token = ?, stop_reason = ?, input_tokens = ?, output_tokens = ?, finished_at = ?
        WHERE id = ? AND status = 'reserved'`,
    )
    .bind(randomToken(16), p.stopReason ?? null, p.inputTokens ?? null, p.outputTokens ?? null, p.now, p.requestId)
    .run();
  return res.meta.changes === 1;
};

/**
 * 予約を返却する。予約中でなければ何もせず false を返す。
 * 確定と返却が同時に走っても、状態を変えられるのはどちらか一方だけで、
 * 残高と台帳は「この試行が状態を変えたとき」（finalize_token が一致するとき）にだけ動く。
 */
export const refundChat = async (db: D1Database, p: CompleteParams): Promise<boolean> => {
  const token = randomToken(16);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE chat_requests
            SET status = 'refunded', finalize_token = ?2, stop_reason = ?3, input_tokens = ?4, output_tokens = ?5, finished_at = ?6
          WHERE id = ?1 AND status = 'reserved'`,
      )
      .bind(p.requestId, token, p.stopReason ?? null, p.inputTokens ?? null, p.outputTokens ?? null, p.now),
    db
      .prepare(
        `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
         SELECT user_id, charged, 'chat_refund', id, ?3
           FROM chat_requests
          WHERE id = ?1 AND finalize_token = ?2 AND charged > 0`,
      )
      .bind(p.requestId, token, p.now),
    db
      .prepare(
        `UPDATE credit_balances
            SET balance = balance + (SELECT charged FROM chat_requests WHERE id = ?1)
          WHERE user_id = (SELECT user_id FROM chat_requests WHERE id = ?1 AND finalize_token = ?2 AND charged > 0)`,
      )
      .bind(p.requestId, token),
  ]);
  return results[0]?.meta.changes === 1;
};

/** 期限切れの予約（Worker が途中で落ちたもの）を返却として片付ける */
export const reclaimExpired = async (db: D1Database, userId: string, now: number): Promise<number> => {
  const { results } = await db
    .prepare(`SELECT id FROM chat_requests WHERE user_id = ? AND status = 'reserved' AND lease_expires_at < ?`)
    .bind(userId, now)
    .all<{ id: string }>();
  let n = 0;
  for (const r of results) {
    if (await refundChat(db, { requestId: r.id, stopReason: 'lease_expired', now })) n++;
  }
  return n;
};

export const reserveChat = async (db: D1Database, p: ReserveParams): Promise<ReserveResult> => {
  await reclaimExpired(db, p.userId, p.now);

  const charged = p.isAdmin ? 0 : creditConfig.costPerChat;
  const { perMinute, perDay } = budgetConfig.chatLimit;
  // 予約の行と台帳の行は、残高の行があるユーザに対してだけ作る（SELECT ... FROM credit_balances）。
  // 残高の行がなければ何も書かれずに終わり、「台帳だけ書かれた」状態は生まれない。
  // ユーザごとの上限（管理者は対象外）も同じ文の条件にして、同時に送られても上限を超えないようにする
  const statements = [
    db
      .prepare(
        `INSERT INTO chat_requests (id, user_id, status, charged, lease_expires_at, created_at)
         SELECT ?1, user_id, 'reserved', ?2, ?3, ?4 FROM credit_balances
          WHERE user_id = ?5
            AND (?6 = 1 OR (
                  (SELECT COUNT(*) FROM chat_requests WHERE user_id = ?5 AND created_at > ?4 - 60000) < ?7
              AND (SELECT COUNT(*) FROM chat_requests WHERE user_id = ?5 AND created_at > ?4 - 86400000) < ?8))`,
      )
      .bind(p.requestId, charged, p.now + creditConfig.leaseMs, p.now, p.userId, p.isAdmin ? 1 : 0, perMinute, perDay),
  ];
  if (charged > 0) {
    statements.push(
      // 1文目が上限で行を作らなかった場合（一致しない INSERT ... SELECT はエラーにならない）に、
      // 残高と台帳だけが動かないよう、どちらも「この予約の行があるとき」に限る。
      // 残高が足りなければ CHECK (balance >= 0) 違反になり、batch 全体がロールバックされる
      db
        .prepare(
          `UPDATE credit_balances SET balance = balance - ?1
            WHERE user_id = ?2 AND EXISTS (SELECT 1 FROM chat_requests WHERE id = ?3 AND user_id = ?2)`,
        )
        .bind(charged, p.userId, p.requestId),
      db
        .prepare(
          `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
           SELECT user_id, ?2, 'chat_reserve', id, ?3 FROM chat_requests WHERE id = ?1`,
        )
        .bind(p.requestId, -charged, p.now),
    );
  }

  try {
    const results = await db.batch(statements);
    if (results[0]?.meta.changes !== 1) return { ok: false, reason: await diagnoseReserveFailure(db, p) };
    return { ok: true, charged };
  } catch {
    return { ok: false, reason: await diagnoseReserveFailure(db, p) };
  }
};

// 失敗の原因はエラーメッセージの文字列ではなく、DB の状態を読み直して判定する
const diagnoseReserveFailure = async (db: D1Database, p: ReserveParams): Promise<ReserveFailure> => {
  const dup = await db.prepare(`SELECT 1 FROM chat_requests WHERE id = ?`).bind(p.requestId).first();
  if (dup) return 'duplicate';
  const busy = await db
    .prepare(`SELECT 1 FROM chat_requests WHERE user_id = ? AND status = 'reserved'`)
    .bind(p.userId)
    .first();
  if (busy) return 'busy';
  if (!p.isAdmin) {
    const counts = await db
      .prepare(
        `SELECT SUM(created_at > ?2 - 60000) AS minute, COUNT(*) AS day
           FROM chat_requests WHERE user_id = ?1 AND created_at > ?2 - 86400000`,
      )
      .bind(p.userId, p.now)
      .first<{ minute: number | null; day: number }>();
    if ((counts?.day ?? 0) >= budgetConfig.chatLimit.perDay) return 'daily_limit';
    if ((counts?.minute ?? 0) >= budgetConfig.chatLimit.perMinute) return 'rate_limited';
  }
  return 'insufficient';
};

export const getBalance = async (db: D1Database, userId: string): Promise<number | null> => {
  const row = await db
    .prepare(`SELECT balance FROM credit_balances WHERE user_id = ?`)
    .bind(userId)
    .first<{ balance: number }>();
  return row?.balance ?? null;
};

export const ledgerSum = async (db: D1Database, userId: string): Promise<number> => {
  const row = await db
    .prepare(`SELECT COALESCE(SUM(delta), 0) AS s FROM credit_ledger WHERE user_id = ?`)
    .bind(userId)
    .first<{ s: number }>();
  return row?.s ?? 0;
};
