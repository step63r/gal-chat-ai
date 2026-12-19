import { expiresAtFor } from '../credits/expiry';
import { randomToken } from '../lib/crypto';
import { findCheckoutForSession } from './checkouts';

/**
 * 購入クレジットの付与と、返金・チャージバックによる差し引き。
 *
 * src/credits/ledger.ts と同じく、残高の変更は台帳への追記と同じ batch で行う。
 * D1 では一致しない UPDATE が失敗扱いにならないので、1文目で finalize_token を書き、
 * 後続の文は「その token が一致するとき」（= この試行が状態を変えたとき）にだけ行に当たるようにしている。
 * これにより、Webhook の重複や、Webhook と決済完了画面からの処理が同時に走っても、付与・差し引きは1回になる。
 */

export interface FulfillParams {
  stripeSessionId: string;
  /** セッションの metadata.requestId */
  requestId?: string;
  /** Stripe のセッションの client_reference_id */
  userId: string | null;
  amountTotal: number | null;
  currency: string | null;
  paymentIntent: string | null;
  now: number;
}

export type FulfillResult = 'granted' | 'already' | 'mismatch' | 'not_found';

export const fulfillCheckout = async (db: D1Database, p: FulfillParams): Promise<FulfillResult> => {
  const row = await findCheckoutForSession(db, p.stripeSessionId, p.requestId);
  if (!row) return 'not_found';
  // 付与する量は自分の DB の行を正とし、Stripe から届いた値はその照合にだけ使う
  if (row.user_id !== p.userId || row.amount !== p.amountTotal || row.currency !== p.currency) return 'mismatch';
  if (row.status === 'paid') return 'already';

  const token = randomToken(16);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE checkout_sessions
            SET status = 'paid', finalize_token = ?2, payment_intent = ?3, paid_at = ?4,
                stripe_session_id = COALESCE(stripe_session_id, ?5)
          WHERE id = ?1 AND status IN ('pending', 'open', 'expired')`,
      )
      .bind(row.id, token, p.paymentIntent, p.now, p.stripeSessionId),
    db
      .prepare(
        `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
         SELECT user_id, credits, 'purchase', id, ?3 FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2`,
      )
      .bind(row.id, token, p.now),
    db
      .prepare(
        `UPDATE credit_balances
            SET balance = balance + (SELECT credits FROM checkout_sessions WHERE id = ?1)
          WHERE user_id = (SELECT user_id FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2)`,
      )
      .bind(row.id, token),
    // 期限は付与した時刻から数える（docs/design/m9c-credit-expiry.md 3.2）
    db
      .prepare(
        `INSERT INTO credit_lots (id, user_id, source, granted, remaining, expires_at, created_at)
         SELECT 'purchase:' || id, user_id, 'purchase', credits, credits, ?3, ?4
           FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2`,
      )
      .bind(row.id, token, expiresAtFor(p.now), p.now),
  ]);
  return results[0]?.meta.changes === 1 ? 'granted' : 'already';
};

export type RevokeResult = 'revoked' | 'nothing' | 'not_found';

const findPaidByPaymentIntent = (db: D1Database, paymentIntent: string) =>
  db
    .prepare(`SELECT id, credits, amount FROM checkout_sessions WHERE payment_intent = ? AND status = 'paid'`)
    .bind(paymentIntent)
    .first<{ id: string; credits: number; amount: number }>();

/** 差し引きの batch を作り直す回数の上限。読んでから書くまでに、会話の予約などで状態が変わった場合に備える */
const REVOKE_ATTEMPTS = 3;

interface LotRow {
  id: string;
  remaining: number;
}

/**
 * 差し引くべき累計を target にする。前回までの累計との差分だけを、残高0を下限に差し引き、
 * 足りない分は unrecovered_credits に記録する（残高の CHECK (balance >= 0) を崩さないため。M5 の決定事項 #4）。
 * 累計で扱うので、イベントが重複しても、届く順序が入れ替わっても、結果は同じになる。
 *
 * どのロットから引くかを先に計算し、その計画を1つの batch で実行する（docs/design/m9c-credit-expiry.md 3.4）。
 * 引く順番は、その購入のロット → 残りのロットを期限の近い順（失効しそうな分から先に引くほうが利用者に有利）。
 * 1文目は「前回までの累計が読んだ値と同じ」ときだけ行に当たり、後続の文はその試行の finalize_token が一致するときだけ動く。
 * 読んでから書くまでにロットや残高が減っていたら CHECK 違反で batch 全体が巻き戻るので、読み直してやり直す。
 * extra は、差し引く量がなくても必ず実行したい文（チャージバックによる購入の停止）
 */
const revokeTo = async (
  db: D1Database,
  sessionId: string,
  target: number,
  now: number,
  extra: D1PreparedStatement[] = [],
): Promise<boolean> => {
  for (let attempt = 1; ; attempt++) {
    const session = await db
      .prepare(`SELECT user_id AS userId, revoked_credits AS revoked FROM checkout_sessions WHERE id = ? AND status = 'paid'`)
      .bind(sessionId)
      .first<{ userId: string; revoked: number }>();
    const need = session ? target - session.revoked : 0;
    if (!session || need <= 0) {
      if (extra.length > 0) await db.batch(extra);
      return false;
    }

    const balance =
      (
        await db
          .prepare(`SELECT balance FROM credit_balances WHERE user_id = ?`)
          .bind(session.userId)
          .first<{ balance: number }>()
      )?.balance ?? 0;
    const { results: lots } = await db
      .prepare(
        `SELECT id, remaining FROM credit_lots WHERE user_id = ?1 AND remaining > 0
          ORDER BY (id = 'purchase:' || ?2) DESC, expires_at, created_at, id`,
      )
      .bind(session.userId, sessionId)
      .all<LotRow>();
    const lotTotal = lots.reduce((sum, l) => sum + l.remaining, 0);
    if (lotTotal !== balance) {
      // 不変条件の崩れ。差し引きは少ない側に合わせて進め、調査できるよう記録する
      console.error(JSON.stringify({ event: 'credit_lot_mismatch', userId: session.userId, balance, lotTotal }));
    }
    const take = Math.min(need, balance, lotTotal);
    const plan: { id: string; amount: number }[] = [];
    let left = take;
    for (const lot of lots) {
      if (left === 0) break;
      const amount = Math.min(lot.remaining, left);
      plan.push({ id: lot.id, amount });
      left -= amount;
    }

    const token = randomToken(16);
    const thisAttempt = `EXISTS (SELECT 1 FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2)`;
    const statements = [
      db
        .prepare(
          `UPDATE checkout_sessions
              SET finalize_token = ?2, last_revoked = ?3, unrecovered_credits = unrecovered_credits + ?4, revoked_credits = ?5
            WHERE id = ?1 AND status = 'paid' AND revoked_credits = ?6`,
        )
        .bind(sessionId, token, take, need - take, target, session.revoked),
      ...plan.map((l) =>
        db
          .prepare(`UPDATE credit_lots SET remaining = remaining - ?3 WHERE id = ?4 AND ${thisAttempt}`)
          .bind(sessionId, token, l.amount, l.id),
      ),
      db
        .prepare(
          `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
           SELECT user_id, -last_revoked, 'purchase_revoke', id || ':' || revoked_credits, ?3
             FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2 AND last_revoked > 0`,
        )
        .bind(sessionId, token, now),
      db
        .prepare(
          `UPDATE credit_balances
              SET balance = balance - (SELECT last_revoked FROM checkout_sessions WHERE id = ?1)
            WHERE user_id = (SELECT user_id FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2)`,
        )
        .bind(sessionId, token),
      ...extra,
    ];
    try {
      const results = await db.batch(statements);
      // 0行なら、読んだあとに別の差し引きが累計を進めていた。読み直して、まだ差分があれば続ける
      if (results[0]?.meta.changes === 1) return true;
    } catch (err) {
      if (attempt >= REVOKE_ATTEMPTS) throw err;
      continue;
    }
    if (attempt >= REVOKE_ATTEMPTS) return false;
  }
};

/** 返金（charge.refunded）。amountRefunded は Stripe の charge.amount_refunded（返金済みの累計額） */
export const revokeForRefund = async (
  db: D1Database,
  p: { paymentIntent: string; amountRefunded: number; now: number },
): Promise<RevokeResult> => {
  const row = await findPaidByPaymentIntent(db, p.paymentIntent);
  if (!row) return 'not_found';
  const refunded = Math.min(Math.max(p.amountRefunded, 0), row.amount);
  const target = Math.floor((row.credits * refunded) / row.amount);
  return (await revokeTo(db, row.id, target, p.now)) ? 'revoked' : 'nothing';
};

/** チャージバック（charge.dispute.created）。全量を差し引き、以後の購入を止める */
export const revokeForDispute = async (
  db: D1Database,
  p: { paymentIntent: string; now: number },
): Promise<RevokeResult> => {
  const row = await findPaidByPaymentIntent(db, p.paymentIntent);
  if (!row) return 'not_found';
  const block = db
    .prepare(
      `UPDATE users SET purchase_blocked_at = COALESCE(purchase_blocked_at, ?2)
        WHERE id = (SELECT user_id FROM checkout_sessions WHERE id = ?1)`,
    )
    .bind(row.id, p.now);
  return (await revokeTo(db, row.id, row.credits, p.now, [block])) ? 'revoked' : 'nothing';
};

/** checkout.session.expired。記録の整理だけで、残高は動かさない */
export const markExpired = async (db: D1Database, stripeSessionId: string): Promise<void> => {
  await db
    .prepare(`UPDATE checkout_sessions SET status = 'expired' WHERE stripe_session_id = ? AND status IN ('pending', 'open')`)
    .bind(stripeSessionId)
    .run();
};
