import { budgetConfig } from '../config/budget';
import { countChatStatements } from '../closeness/level';
import { creditConfig } from '../config/credits';
import { randomToken } from '../lib/crypto';
import { expireLotsForUser } from './expiry';

/**
 * クレジットの予約・確定・返却。
 *
 * 残高の変更は、必ず「台帳への追記」と同じ batch（= 1トランザクション）で行う。
 * D1 の batch は途中の文が失敗すると全体がロールバックされるが、一致しない UPDATE は失敗扱いにならない。
 * そのため、条件を満たさないときに止めたい処理は、制約違反（CHECK / UNIQUE）か、
 * 「前の文で書いた finalize_token が一致するときだけ動く」条件付きの文で表現している。
 *
 * クレジットは期限ごとのロット（credit_lots）に分かれている。予約は期限の近いロットから引き、
 * 返却は引いたロットへ戻す。残高 ＝ 台帳の合計 ＝ ロットの残りの合計、を常に保つ（src/credits/expiry.ts）。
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
  /** 返答が正常に完了した往復なら true。親密度の往復数と日数に数える（クレジットの消費とは別の条件） */
  countsTowardCloseness?: boolean;
}

/** 予約を確定する（消費）。予約中でなければ何もせず false を返す */
export const completeChat = async (db: D1Database, p: CompleteParams): Promise<boolean> => {
  const token = randomToken(16);
  const complete = db
    .prepare(
      `UPDATE chat_requests
          SET status = 'completed', finalize_token = ?, stop_reason = ?, input_tokens = ?, output_tokens = ?, finished_at = ?
        WHERE id = ? AND status = 'reserved'`,
    )
    .bind(token, p.stopReason ?? null, p.inputTokens ?? null, p.outputTokens ?? null, p.now, p.requestId);
  const counting = p.countsTowardCloseness ? countChatStatements(db, p.requestId, token, p.now) : [];
  const results = await db.batch([complete, ...counting]);
  return results[0]?.meta.changes === 1;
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
    // 引いたロットへ戻す。返却の前にロットが失効していても戻し、次の失効の処理で改めて失効させる
    db
      .prepare(
        `UPDATE credit_lots
            SET remaining = remaining + (SELECT charged FROM chat_requests WHERE id = ?1)
          WHERE id = (SELECT lot_id FROM chat_requests WHERE id = ?1 AND finalize_token = ?2 AND charged > 0)`,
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
  await expireLotsForUser(db, p.userId, p.now);

  const charged = p.isAdmin ? 0 : creditConfig.costPerChat;
  const { perMinute, perDay } = budgetConfig.chatLimit;
  // 予約の行と台帳の行は、残高の行があるユーザに対してだけ作る（SELECT ... FROM credit_balances）。
  // 残高の行がなければ何も書かれずに終わり、「台帳だけ書かれた」状態は生まれない。
  // ユーザごとの上限（管理者は対象外）も同じ文の条件にして、同時に送られても上限を超えないようにする。
  // 引くロットは「期限内で残りが足り、期限の最も近いもの」。そのようなロットがなければ行を作らない（＝ 残高不足）。
  // D1 は書き込みを順に処理するので、ここで選んだロットと、次の文で減らすロットは食い違わない
  const usableLot = `SELECT id FROM credit_lots
                      WHERE user_id = ?5 AND remaining >= ?2 AND expires_at > ?4
                      ORDER BY expires_at, created_at, id LIMIT 1`;
  const statements = [
    db
      .prepare(
        `INSERT INTO chat_requests (id, user_id, status, charged, lease_expires_at, created_at, lot_id)
         SELECT ?1, user_id, 'reserved', ?2, ?3, ?4, CASE WHEN ?2 > 0 THEN (${usableLot}) END FROM credit_balances
          WHERE user_id = ?5
            AND (?2 = 0 OR EXISTS (${usableLot}))
            AND (?6 = 1 OR (
                  (SELECT COUNT(*) FROM chat_requests WHERE user_id = ?5 AND created_at > ?4 - 60000) < ?7
              AND (SELECT COUNT(*) FROM chat_requests WHERE user_id = ?5 AND created_at > ?4 - 86400000) < ?8))`,
      )
      .bind(p.requestId, charged, p.now + creditConfig.leaseMs, p.now, p.userId, p.isAdmin ? 1 : 0, perMinute, perDay),
  ];
  if (charged > 0) {
    statements.push(
      // 足りなければ CHECK (remaining >= 0) 違反になり、batch 全体がロールバックされる
      db
        .prepare(
          `UPDATE credit_lots SET remaining = remaining - ?1
            WHERE id = (SELECT lot_id FROM chat_requests WHERE id = ?2 AND user_id = ?3)`,
        )
        .bind(charged, p.requestId, p.userId),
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
