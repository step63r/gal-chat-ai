import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { attachStripeSession, createPendingCheckout, getCheckout } from '../src/billing/checkouts';
import { gatewayFromEnv, isTestSecretKey, isWebhookSecret } from '../src/billing/stripe';
import { findPack } from '../src/config/billing';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { createTestUser } from './helpers/db';
import { WEBHOOK_SECRET, makeEvent, postWebhook, signPayload, stripeEnv } from './helpers/stripe';

const db = env.DB;
const pack = findPack('pack_200')!;
const app = createApp();

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const expectBalance = async (userId: string, expected: number) => {
  expect(await getBalance(db, userId)).toBe(expected);
  expect(await ledgerSum(db, userId)).toBe(expected);
};

const openCheckout = async (balance = 0) => {
  const user = await createTestUser({ balance });
  const id = crypto.randomUUID();
  const created = await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
  if (!created.ok) throw new Error(created.reason);
  const sessionId = `cs_test_${crypto.randomUUID()}`;
  await attachStripeSession(db, id, sessionId);
  return { user, id, sessionId, paymentIntent: `pi_test_${crypto.randomUUID()}` };
};

const sessionObject = (c: Awaited<ReturnType<typeof openCheckout>>, override: Record<string, unknown> = {}) => ({
  id: c.sessionId,
  object: 'checkout.session',
  payment_status: 'paid',
  status: 'complete',
  client_reference_id: c.user,
  amount_total: pack.amount,
  currency: pack.currency,
  payment_intent: c.paymentIntent,
  metadata: { requestId: c.id },
  ...override,
});

const completed = (c: Awaited<ReturnType<typeof openCheckout>>, override: Record<string, unknown> = {}, id?: string) =>
  makeEvent('checkout.session.completed', sessionObject(c, override), { id });

const eventCount = async (id: string) =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM stripe_events WHERE id = ?`).bind(id).first<{ n: number }>())?.n;

describe('POST /api/stripe/webhook：署名', () => {
  it('正しい署名の checkout.session.completed で付与し、イベントを記録する', async () => {
    const c = await openCheckout(5);
    const ev = completed(c);
    const res = await postWebhook(app, ev);
    expect(res.status).toBe(200);
    await expectBalance(c.user, 205);
    expect(await eventCount(ev.id)).toBe(1);
  });

  it.each([
    ['本文を改ざんした', async (payload: string) => ({ signature: await signPayload(payload), body: payload.replace('"paid"', '"paid" ') })],
    ['別のシークレットで署名した', async (payload: string) => ({ signature: await signPayload(payload, 'whsec_other0123456789') })],
    [
      '5分より古いタイムスタンプ',
      async (payload: string) => ({ signature: await signPayload(payload, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600) }),
    ],
    ['署名ヘッダがない', async () => ({ signature: null })],
    ['署名が壊れている', async () => ({ signature: 't=1,v1=deadbeef' })],
  ])('%sなら 400 で、付与も記録もしない', async (_, make) => {
    const c = await openCheckout();
    const ev = completed(c);
    const res = await postWebhook(app, ev, await make(JSON.stringify(ev)));
    expect(res.status).toBe(400);
    await expectBalance(c.user, 0);
    expect(await eventCount(ev.id)).toBe(0);
  });

  it('livemode: true のイベントは、署名が正しくても 400 で拒否する', async () => {
    const c = await openCheckout();
    const ev = makeEvent('checkout.session.completed', sessionObject(c), { livemode: true });
    expect((await postWebhook(app, ev)).status).toBe(400);
    await expectBalance(c.user, 0);
    expect(await eventCount(ev.id)).toBe(0);
  });
});

describe('POST /api/stripe/webhook：設定', () => {
  it.each([
    ['本番のシークレットキー', { STRIPE_SECRET_KEY: 'sk_live_dummy0123456789' }],
    ['本番の制限付きキー', { STRIPE_SECRET_KEY: 'rk_live_dummy0123456789' }],
    ['シークレットキーなし', { STRIPE_SECRET_KEY: undefined }],
    ['Webhook のシークレットなし', { STRIPE_WEBHOOK_SECRET: undefined }],
  ])('%sでは 503 で、付与しない', async (_, override) => {
    const c = await openCheckout();
    const res = await postWebhook(app, completed(c), { e: { ...stripeEnv, ...override } });
    expect(res.status).toBe(503);
    await expectBalance(c.user, 0);
  });

  it('キーの判定：テストモードのキーだけを受け付ける', () => {
    expect(isTestSecretKey('sk_test_abc')).toBe(true);
    expect(isTestSecretKey('rk_test_abc')).toBe(true);
    expect(isTestSecretKey('sk_live_abc')).toBe(false);
    expect(isTestSecretKey('pk_test_abc')).toBe(false);
    expect(isTestSecretKey(undefined)).toBe(false);
    expect(isWebhookSecret('whsec_abc')).toBe(true);
    expect(isWebhookSecret('sk_test_abc')).toBe(false);
    expect(gatewayFromEnv({ STRIPE_SECRET_KEY: 'sk_live_abc' })).toBeNull();
    expect(gatewayFromEnv({ STRIPE_SECRET_KEY: 'sk_test_abc' })).not.toBeNull();
  });
});

describe('POST /api/stripe/webhook：本番モード（STRIPE_MODE=live）', () => {
  const liveEnv = { ...stripeEnv, STRIPE_MODE: 'live', STRIPE_SECRET_KEY: 'rk_live_dummy0123456789' };
  const liveEvent = (c: Awaited<ReturnType<typeof openCheckout>>) =>
    makeEvent('checkout.session.completed', sessionObject(c), { livemode: true });

  it('本番のイベントで付与する。2回届いても1回', async () => {
    const c = await openCheckout();
    const ev = liveEvent(c);
    expect((await postWebhook(app, ev, { e: liveEnv })).status).toBe(200);
    expect((await postWebhook(app, ev, { e: liveEnv })).status).toBe(200);
    await expectBalance(c.user, 200);
  });

  it('テストモードのイベントは 400 で、付与も記録もしない', async () => {
    const c = await openCheckout();
    const ev = completed(c);
    expect((await postWebhook(app, ev, { e: liveEnv })).status).toBe(400);
    await expectBalance(c.user, 0);
    expect(await eventCount(ev.id)).toBe(0);
  });

  it('テストモードのキーでは 503 で、付与しない', async () => {
    const c = await openCheckout();
    const res = await postWebhook(app, liveEvent(c), { e: { ...liveEnv, STRIPE_SECRET_KEY: 'sk_test_dummy0123456789' } });
    expect(res.status).toBe(503);
    await expectBalance(c.user, 0);
  });

  it('ゲートウェイは本番のキーだけで作る。"live" 以外の値はテストモードになる', () => {
    expect(gatewayFromEnv({ STRIPE_MODE: 'live', STRIPE_SECRET_KEY: 'rk_live_abc' })).not.toBeNull();
    expect(gatewayFromEnv({ STRIPE_MODE: 'live', STRIPE_SECRET_KEY: 'sk_test_abc' })).toBeNull();
    for (const STRIPE_MODE of ['LIVE', 'live ', '']) {
      expect(gatewayFromEnv({ STRIPE_MODE, STRIPE_SECRET_KEY: 'sk_live_abc' })).toBeNull();
    }
  });
});

describe('POST /api/stripe/webhook：冪等性と照合', () => {
  it('同じイベントを2回送っても、付与は1回', async () => {
    const c = await openCheckout();
    const ev = completed(c);
    expect((await postWebhook(app, ev)).status).toBe(200);
    expect((await postWebhook(app, ev)).status).toBe(200);
    await expectBalance(c.user, 200);
    expect(await eventCount(ev.id)).toBe(1);
  });

  it('別のイベント ID で同じセッションが届いても（同時でも）、付与は1回', async () => {
    const c = await openCheckout();
    const results = await Promise.all([
      postWebhook(app, completed(c)),
      postWebhook(app, completed(c)),
      postWebhook(app, makeEvent('checkout.session.async_payment_succeeded', sessionObject(c))),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    await expectBalance(c.user, 200);
  });

  it('payment_status が paid でなければ付与しない', async () => {
    const c = await openCheckout();
    expect((await postWebhook(app, completed(c, { payment_status: 'unpaid' }))).status).toBe(200);
    await expectBalance(c.user, 0);
  });

  it.each([
    ['金額', { amount_total: 1 }],
    ['通貨', { currency: 'usd' }],
    ['ユーザ', { client_reference_id: 'someone-else' }],
  ])('%sが記録と違うセッションは付与しない（200 で受け流す）', async (_, override) => {
    const c = await openCheckout();
    expect((await postWebhook(app, completed(c, override))).status).toBe(200);
    await expectBalance(c.user, 0);
  });

  it('このアプリで作っていないセッションは、付与せず 200', async () => {
    const c = await openCheckout();
    const res = await postWebhook(app, completed(c, { id: 'cs_test_unknown', metadata: {} }));
    expect(res.status).toBe(200);
    await expectBalance(c.user, 0);
  });

  it('checkout.session.expired で期限切れとして記録する', async () => {
    const c = await openCheckout();
    await postWebhook(app, makeEvent('checkout.session.expired', sessionObject(c, { payment_status: 'unpaid', status: 'expired' })));
    expect((await getCheckout(db, c.id))?.status).toBe('expired');
  });

  it('対象外のイベントは 200 で無視する', async () => {
    const res = await postWebhook(app, makeEvent('customer.created', { id: 'cus_test' }));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/stripe/webhook：返金とチャージバック', () => {
  const refunded = (c: { paymentIntent: string }, amountRefunded: number) =>
    makeEvent('charge.refunded', {
      id: `ch_test_${crypto.randomUUID()}`,
      object: 'charge',
      amount: pack.amount,
      amount_refunded: amountRefunded,
      payment_intent: c.paymentIntent,
    });

  it('付与より先に届いた返金は 503（再送させる）。付与のあとに再送されると差し引く', async () => {
    const c = await openCheckout();
    const refund = refunded(c, pack.amount);
    expect((await postWebhook(app, refund)).status).toBe(503);
    expect((await postWebhook(app, completed(c))).status).toBe(200);
    await expectBalance(c.user, 200);
    expect((await postWebhook(app, refund)).status).toBe(200);
    await expectBalance(c.user, 0);
  });

  it('部分返金で、返金額に応じて差し引く', async () => {
    const c = await openCheckout();
    await postWebhook(app, completed(c));
    expect((await postWebhook(app, refunded(c, 100))).status).toBe(200);
    await expectBalance(c.user, 160);
  });

  it('チャージバックで全量を差し引き、購入を止める', async () => {
    const c = await openCheckout(7);
    await postWebhook(app, completed(c));
    const dispute = makeEvent('charge.dispute.created', {
      id: `dp_test_${crypto.randomUUID()}`,
      object: 'dispute',
      amount: pack.amount,
      payment_intent: c.paymentIntent,
      status: 'needs_response',
    });
    expect((await postWebhook(app, dispute)).status).toBe(200);
    await expectBalance(c.user, 7);
    const user = await db
      .prepare(`SELECT purchase_blocked_at FROM users WHERE id = ?`)
      .bind(c.user)
      .first<{ purchase_blocked_at: number | null }>();
    expect(user?.purchase_blocked_at).not.toBeNull();
  });
});

describe('requestGuard の除外', () => {
  it('Webhook は別サイトの Origin が付いていても、署名が正しければ処理する', async () => {
    const c = await openCheckout();
    const res = await postWebhook(app, completed(c), { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(200);
    await expectBalance(c.user, 200);
  });

  it('ほかの API には、これまでどおり JSON 必須と Origin の照合が効く', async () => {
    const e = { ...stripeEnv, APP_ORIGIN: 'http://localhost:8787' };
    const plain = await app.request('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'text/plain' } }, e);
    expect(plain.status).toBe(415);
    const cross = await app.request(
      '/api/auth/logout',
      { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' },
      e,
    );
    expect(cross.status).toBe(403);
    // 似たパスは除外されない（完全一致だけ）
    const similar = await app.request('/api/stripe/webhook2', { method: 'POST', headers: { 'content-type': 'text/plain' } }, e);
    expect(similar.status).toBe(415);
  });
});
