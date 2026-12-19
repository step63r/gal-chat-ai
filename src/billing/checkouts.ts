import { billingConfig, type CreditPack, type PackId } from '../config/billing';

export interface CheckoutRow {
  id: string;
  stripe_session_id: string | null;
  user_id: string;
  pack_id: string;
  credits: number;
  amount: number;
  currency: string;
  status: 'pending' | 'open' | 'paid' | 'expired';
  payment_intent: string | null;
  revoked_credits: number;
  unrecovered_credits: number;
  created_at: number;
  paid_at: number | null;
}

export type CreatePendingResult =
  | { ok: true; row: CheckoutRow; created: boolean }
  | { ok: false; reason: 'rate_limited' | 'blocked' | 'conflict' };

/**
 * Stripe を呼ぶ前に、購入の行を pending で作る。
 * 上限（直近の件数）と購入停止の判定を INSERT と同じ1つの文で行い、同時に要求されても上限を超えないようにしている。
 * 同じ id（requestId）の再送なら、既存の行を返す（呼び出し側は同じ冪等キーで Stripe を呼び直せる）。
 */
export const createPendingCheckout = async (
  db: D1Database,
  p: { id: string; userId: string; pack: CreditPack & { id: PackId }; now: number },
): Promise<CreatePendingResult> => {
  const { max, windowMs } = billingConfig.checkoutLimit;
  let changes = 0;
  try {
    const res = await db
      .prepare(
        `INSERT INTO checkout_sessions (id, user_id, pack_id, credits, amount, currency, status, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7
          WHERE (SELECT purchase_blocked_at FROM users WHERE id = ?2) IS NULL
            AND EXISTS (SELECT 1 FROM users WHERE id = ?2)
            AND (SELECT COUNT(*) FROM checkout_sessions WHERE user_id = ?2 AND created_at > ?8) < ?9`,
      )
      .bind(p.id, p.userId, p.pack.id, p.pack.credits, p.pack.amount, p.pack.currency, p.now, p.now - windowMs, max)
      .run();
    changes = res.meta.changes;
  } catch {
    // 主キー（id）の重複。下で既存の行を読み直して判定する
  }
  if (changes === 1) {
    const row = await getCheckout(db, p.id);
    if (row) return { ok: true, row, created: true };
  }

  const existing = await getCheckout(db, p.id);
  if (existing) {
    // 他人の requestId や、別のパックでの再送は受け付けない（冪等キーの取り違え）
    if (existing.user_id !== p.userId || existing.pack_id !== p.pack.id) return { ok: false, reason: 'conflict' };
    return { ok: true, row: existing, created: false };
  }
  const user = await db
    .prepare(`SELECT purchase_blocked_at FROM users WHERE id = ?`)
    .bind(p.userId)
    .first<{ purchase_blocked_at: number | null }>();
  if (!user || user.purchase_blocked_at !== null) return { ok: false, reason: 'blocked' };
  return { ok: false, reason: 'rate_limited' };
};

/** Stripe のセッション ID を記録する。すでに記録済みなら何もしない */
export const attachStripeSession = async (db: D1Database, id: string, stripeSessionId: string): Promise<void> => {
  await db
    .prepare(
      `UPDATE checkout_sessions SET stripe_session_id = ?2, status = CASE WHEN status = 'pending' THEN 'open' ELSE status END
        WHERE id = ?1 AND stripe_session_id IS NULL`,
    )
    .bind(id, stripeSessionId)
    .run();
};

export const getCheckout = (db: D1Database, id: string) =>
  db.prepare(`SELECT * FROM checkout_sessions WHERE id = ?`).bind(id).first<CheckoutRow>();

/** Stripe のセッション ID で探し、見つからなければ metadata の requestId で探す（記録前に決済された場合の取りこぼし対策） */
export const findCheckoutForSession = async (
  db: D1Database,
  stripeSessionId: string,
  requestId: string | undefined,
): Promise<CheckoutRow | null> => {
  const bySession = await db
    .prepare(`SELECT * FROM checkout_sessions WHERE stripe_session_id = ?`)
    .bind(stripeSessionId)
    .first<CheckoutRow>();
  if (bySession) return bySession;
  if (!requestId) return null;
  return db
    .prepare(`SELECT * FROM checkout_sessions WHERE id = ? AND stripe_session_id IS NULL`)
    .bind(requestId)
    .first<CheckoutRow>();
};
