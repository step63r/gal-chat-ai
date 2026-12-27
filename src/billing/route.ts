import { Hono } from 'hono';
import { type AuthVariables, requireUser } from '../auth/session';
import { billingConfig, findPack } from '../config/billing';
import { expireLotsForUser } from '../credits/expiry';
import { getBalance } from '../credits/ledger';
import { attachStripeSession, createPendingCheckout } from './checkouts';
import { fulfillCheckout } from './fulfillment';
import { type StripeEnv, type StripeGateway, stripeMode } from './stripe';

export type BillingEnv = StripeEnv & { DB: D1Database; APP_ORIGIN?: string };

export interface BillingRouteDeps {
  getStripe: (env: StripeEnv) => StripeGateway | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 設定したモードのセッション ID だけを受け付ける
const SESSION_ID = {
  test: /^cs_test_[A-Za-z0-9]{1,200}$/,
  live: /^cs_live_[A-Za-z0-9]{1,200}$/,
} as const;
// Stripe が返す決済画面の URL。これ以外の URL にユーザを送らない
const CHECKOUT_URL_PREFIX = 'https://checkout.stripe.com/';

const readJson = async (req: Request): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await req.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export const createBillingRoute = (deps: BillingRouteDeps) => {
  const route = new Hono<{ Bindings: BillingEnv; Variables: AuthVariables }>();

  route.get('/packs', (c) =>
    c.json({
      packs: Object.entries(billingConfig.packs).map(([id, p]) => ({
        id,
        name: p.name,
        credits: p.credits,
        amount: p.amount,
        currency: p.currency,
      })),
      // 画面の「実際の請求は発生しません」の表示は、これがないときだけ出す
      ...(stripeMode(c.env) === 'live' ? { live: true } : {}),
    }),
  );

  /**
   * 購入画面（Stripe Checkout）を作る。金額とクレジット数はサーバの設定から取り、クライアントの値は使わない。
   * 先に DB に行を作ってから Stripe を呼ぶ（Stripe にだけセッションがあり、決済されても付与できない状態を作らない）
   */
  route.post('/checkout', requireUser, async (c) => {
    const user = c.var.user as NonNullable<typeof c.var.user>;
    const body = await readJson(c.req.raw);
    const requestId = typeof body?.requestId === 'string' && UUID.test(body.requestId) ? body.requestId.toLowerCase() : null;
    if (!requestId) return c.json({ error: 'invalid_request_id' }, 400);
    const pack = findPack(body?.packId);
    if (!pack) return c.json({ error: 'invalid_pack' }, 400);

    const stripe = deps.getStripe(c.env);
    if (!stripe || !c.env.APP_ORIGIN) {
      console.error(JSON.stringify({ event: 'stripe_config_error' }));
      return c.json({ error: 'unavailable' }, 503);
    }

    const now = Date.now();
    const pending = await createPendingCheckout(c.env.DB, { id: requestId, userId: user.id, pack, now });
    if (!pending.ok) {
      const status = { blocked: 403, rate_limited: 429, conflict: 409 } as const;
      return c.json({ error: pending.reason }, status[pending.reason]);
    }

    try {
      let session;
      if (pending.row.stripe_session_id) {
        // 再送。同じセッションがまだ使えるならその URL を返す。新しく作り直すと、Stripe 側にだけ
        // セッションができて付与できなくなる（行には先に作ったセッション ID が記録済みのため）
        session = await stripe.retrieveCheckoutSession(pending.row.stripe_session_id);
        if (session.paymentStatus === 'paid' || !session.url) return c.json({ error: 'already_used' }, 409);
      } else {
        session = await stripe.createCheckoutSession({
          requestId,
          userId: user.id,
          email: user.email,
          pack,
          successUrl: `${c.env.APP_ORIGIN}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
          cancelUrl: `${c.env.APP_ORIGIN}/billing/cancel`,
          expiresAt: Math.floor((now + billingConfig.checkoutExpiryMs) / 1000),
        });
        await attachStripeSession(c.env.DB, requestId, session.id);
      }
      if (!session.url?.startsWith(CHECKOUT_URL_PREFIX)) throw new Error('unexpected checkout url');
      console.log(JSON.stringify({ event: 'checkout_created', userId: user.id, requestId, packId: pack.id }));
      return c.json({ url: session.url });
    } catch (err) {
      // Stripe のエラー文は内部情報を含みうるので、クライアントには返さない。ログには、原因の調査に要る
      // 種類・コード・パラメータ名だけを残す（メッセージ本文はキーの一部などを含みうるので残さない）
      const e = err as { type?: string; code?: string; param?: string; statusCode?: number; requestId?: string };
      console.error(
        JSON.stringify({
          event: 'checkout_create_failed',
          requestId,
          errorType: e?.type ?? 'unknown',
          code: e?.code,
          param: e?.param,
          statusCode: e?.statusCode,
          stripeRequestId: e?.requestId,
        }),
      );
      return c.json({ error: 'payment_unavailable' }, 502);
    }
  });

  /**
   * 決済完了の画面から呼ぶ、付与の予備の経路（Webhook の遅れに備える）。
   * 画面を開いたことやクライアントの申告では付与しない。サーバが Stripe からセッションを取得し直して判定する。
   */
  route.post('/confirm', requireUser, async (c) => {
    const user = c.var.user as NonNullable<typeof c.var.user>;
    const body = await readJson(c.req.raw);
    const sessionId = typeof body?.sessionId === 'string' && SESSION_ID[stripeMode(c.env)].test(body.sessionId) ? body.sessionId : null;
    if (!sessionId) return c.json({ error: 'invalid_session_id' }, 400);

    // ログイン中のユーザが作ったセッションだけを扱う（他人のセッション ID では何もしない）
    const row = await c.env.DB.prepare(`SELECT status FROM checkout_sessions WHERE stripe_session_id = ? AND user_id = ?`)
      .bind(sessionId, user.id)
      .first<{ status: string }>();
    if (!row) return c.json({ error: 'not_found' }, 404);

    const respond = async (status: 'paid' | 'pending') => {
      await expireLotsForUser(c.env.DB, user.id, Date.now());
      return c.json({ status, balance: await getBalance(c.env.DB, user.id) });
    };
    if (row.status === 'paid') return respond('paid');

    const stripe = deps.getStripe(c.env);
    if (!stripe) return c.json({ error: 'unavailable' }, 503);

    let session;
    try {
      session = await stripe.retrieveCheckoutSession(sessionId);
    } catch {
      console.error(JSON.stringify({ event: 'checkout_retrieve_failed', userId: user.id }));
      return c.json({ error: 'payment_unavailable' }, 502);
    }
    if (session.paymentStatus !== 'paid') return respond('pending');

    const result = await fulfillCheckout(c.env.DB, {
      stripeSessionId: session.id,
      requestId: session.requestId,
      userId: session.clientReferenceId,
      amountTotal: session.amountTotal,
      currency: session.currency,
      paymentIntent: session.paymentIntent,
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: 'checkout_confirm', userId: user.id, result }));
    if (result === 'granted' || result === 'already') return respond('paid');
    return c.json({ error: 'mismatch' }, 409);
  });

  return route;
};
