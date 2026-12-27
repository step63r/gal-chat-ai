import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { fulfillCheckout, markExpired, revokeForDispute, revokeForRefund } from './fulfillment';
import {
  isSecretKeyFor,
  isWebhookSecret,
  type StripeEnv,
  stripeMode,
  toSessionInfo,
  verifyWebhook,
} from './stripe';

export type WebhookEnv = StripeEnv & { DB: D1Database };

const idOf = (v: unknown): string | null =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v && typeof v.id === 'string' ? v.id : null;

type Outcome = { status: 200 | 503; result: string };

/**
 * イベントの種類ごとの処理。どの処理も冪等なので、同じイベントが何度届いても結果は変わらない
 * （stripe_events は監査用の記録で、重複の判定には使っていない）。
 */
const handleEvent = async (db: D1Database, type: string, object: unknown, now: number): Promise<Outcome> => {
  switch (type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const s = toSessionInfo(object);
      if (!s) return { status: 200, result: 'malformed' };
      if (s.paymentStatus !== 'paid') return { status: 200, result: 'not_paid' };
      const result = await fulfillCheckout(db, {
        stripeSessionId: s.id,
        requestId: s.requestId,
        userId: s.clientReferenceId,
        amountTotal: s.amountTotal,
        currency: s.currency,
        paymentIntent: s.paymentIntent,
        now,
      });
      // not_found（このアプリで作っていないセッション）と mismatch は、再送されても結果が変わらないので 200 で受け流す
      return { status: 200, result };
    }
    case 'checkout.session.expired': {
      const s = toSessionInfo(object);
      if (s) await markExpired(db, s.id);
      return { status: 200, result: 'expired' };
    }
    case 'charge.refunded': {
      const o = (object ?? {}) as Record<string, unknown>;
      const pi = idOf(o.payment_intent);
      if (!pi || typeof o.amount_refunded !== 'number') return { status: 200, result: 'malformed' };
      const result = await revokeForRefund(db, { paymentIntent: pi, amountRefunded: o.amount_refunded, now });
      // 付与より先に届いた（届く順序は保証されない）。503 で Stripe に再送させ、付与のあとで差し引く
      return { status: result === 'not_found' ? 503 : 200, result };
    }
    case 'charge.dispute.created': {
      const o = (object ?? {}) as Record<string, unknown>;
      const pi = idOf(o.payment_intent);
      if (!pi) return { status: 200, result: 'malformed' };
      const result = await revokeForDispute(db, { paymentIntent: pi, now });
      return { status: result === 'not_found' ? 503 : 200, result };
    }
    default:
      // charge.dispute.closed などは記録（ログと stripe_events）だけ。勝った場合の戻しは管理者が判断する
      return { status: 200, result: 'ignored' };
  }
};

/**
 * Stripe からの Webhook。セッションも CSRF 対策（requestGuard）も通さず、署名だけで認証する。
 * クライアントからの「支払い完了」の申告では付与しない（CLAUDE.md 5.1）。付与のきっかけはこの署名つきのイベントと、
 * サーバが Stripe から取得し直したセッション（/api/billing/confirm、5c）だけ。
 */
export const createStripeWebhookRoute = () => {
  const route = new Hono<{ Bindings: WebhookEnv }>();

  route.post(
    '/webhook',
    bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const secret = c.env.STRIPE_WEBHOOK_SECRET;
      const mode = stripeMode(c.env);
      // キーがモードと違う環境は設定の誤りなので、イベントも処理しない
      if (!isWebhookSecret(secret) || !isSecretKeyFor(c.env.STRIPE_SECRET_KEY, mode)) {
        console.error(JSON.stringify({ event: 'stripe_config_error' }));
        return c.json({ error: 'unavailable' }, 503);
      }

      // 署名は生の本文に付いているので、JSON として解釈し直さずにテキストのまま検証する
      const raw = await c.req.text();
      const event = await verifyWebhook(raw, c.req.header('stripe-signature') ?? '', secret);
      if (!event) return c.json({ error: 'invalid_signature' }, 400);
      if (event.livemode !== (mode === 'live')) {
        // テストと本番のイベントが取り違えられた場合の安全装置（テストカードの決済で本番の付与をしない）
        console.error(JSON.stringify({ event: 'stripe_livemode_rejected', eventId: event.id, mode }));
        return c.json({ error: 'livemode_not_allowed' }, 400);
      }

      const now = Date.now();
      try {
        await c.env.DB.prepare(`INSERT OR IGNORE INTO stripe_events (id, type, received_at) VALUES (?, ?, ?)`)
          .bind(event.id, event.type, now)
          .run();
        const outcome = await handleEvent(c.env.DB, event.type, event.object, now);
        console.log(
          JSON.stringify({ event: 'stripe_webhook', eventId: event.id, type: event.type, result: outcome.result }),
        );
        return outcome.status === 200 ? c.json({ received: true }) : c.json({ error: 'retry_later' }, 503);
      } catch {
        // DB のエラーなど。500 を返せば Stripe が再送する
        console.error(JSON.stringify({ event: 'stripe_webhook_failed', eventId: event.id, type: event.type }));
        return c.json({ error: 'internal' }, 500);
      }
    },
  );

  return route;
};
