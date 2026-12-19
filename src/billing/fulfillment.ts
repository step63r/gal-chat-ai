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
  ]);
  return results[0]?.meta.changes === 1 ? 'granted' : 'already';
};

export type RevokeResult = 'revoked' | 'nothing' | 'not_found';

const findPaidByPaymentIntent = (db: D1Database, paymentIntent: string) =>
  db
    .prepare(`SELECT id, credits, amount FROM checkout_sessions WHERE payment_intent = ? AND status = 'paid'`)
    .bind(paymentIntent)
    .first<{ id: string; credits: number; amount: number }>();

/**
 * 差し引くべき累計を target にする。前回までの累計との差分だけを、残高0を下限に差し引き、
 * 足りない分は unrecovered_credits に記録する（残高の CHECK (balance >= 0) を崩さないため。決定事項 #4）。
 * 累計で扱うので、イベントが重複しても、届く順序が入れ替わっても、結果は同じになる。
 */
const revokeTo = (db: D1Database, id: string, target: number, now: number) => {
  const token = randomToken(16);
  return [
    // SQLite の UPDATE では、SET の右辺はすべて更新前の値で評価される（revoked_credits は前回までの累計）
    db
      .prepare(
        `UPDATE checkout_sessions
            SET finalize_token = ?2,
                last_revoked = MIN((SELECT balance FROM credit_balances WHERE user_id = checkout_sessions.user_id), ?3 - revoked_credits),
                unrecovered_credits = unrecovered_credits + (?3 - revoked_credits)
                  - MIN((SELECT balance FROM credit_balances WHERE user_id = checkout_sessions.user_id), ?3 - revoked_credits),
                revoked_credits = ?3
          WHERE id = ?1 AND status = 'paid' AND revoked_credits < ?3`,
      )
      .bind(id, token, target),
    db
      .prepare(
        `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
         SELECT user_id, -last_revoked, 'purchase_revoke', id || ':' || revoked_credits, ?3
           FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2 AND last_revoked > 0`,
      )
      .bind(id, token, now),
    db
      .prepare(
        `UPDATE credit_balances
            SET balance = balance - (SELECT last_revoked FROM checkout_sessions WHERE id = ?1)
          WHERE user_id = (SELECT user_id FROM checkout_sessions WHERE id = ?1 AND finalize_token = ?2)`,
      )
      .bind(id, token),
  ];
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
  const results = await db.batch(revokeTo(db, row.id, target, p.now));
  return results[0]?.meta.changes === 1 ? 'revoked' : 'nothing';
};

/** チャージバック（charge.dispute.created）。全量を差し引き、以後の購入を止める */
export const revokeForDispute = async (
  db: D1Database,
  p: { paymentIntent: string; now: number },
): Promise<RevokeResult> => {
  const row = await findPaidByPaymentIntent(db, p.paymentIntent);
  if (!row) return 'not_found';
  const results = await db.batch([
    ...revokeTo(db, row.id, row.credits, p.now),
    db
      .prepare(
        `UPDATE users SET purchase_blocked_at = COALESCE(purchase_blocked_at, ?2)
          WHERE id = (SELECT user_id FROM checkout_sessions WHERE id = ?1)`,
      )
      .bind(row.id, p.now),
  ]);
  return results[0]?.meta.changes === 1 ? 'revoked' : 'nothing';
};

/** checkout.session.expired。記録の整理だけで、残高は動かさない */
export const markExpired = async (db: D1Database, stripeSessionId: string): Promise<void> => {
  await db
    .prepare(`UPDATE checkout_sessions SET status = 'expired' WHERE stripe_session_id = ? AND status IN ('pending', 'open')`)
    .bind(stripeSessionId)
    .run();
};
