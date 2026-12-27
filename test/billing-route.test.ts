import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { getCheckout } from '../src/billing/checkouts';
import type { CheckoutSessionInfo, CreateCheckoutParams, StripeGateway } from '../src/billing/stripe';
import { billingConfig, findPack } from '../src/config/billing';
import { createMockProvider } from '../src/llm/mock';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { createTestUser } from './helpers/db';
import { makeEvent, postWebhook, stripeEnv } from './helpers/stripe';

const db = env.DB;
const pack = findPack('pack_200')!;
const ORIGIN = 'http://localhost:8787';
const testEnv = { ...stripeEnv, APP_ORIGIN: ORIGIN };

/** Stripe を呼ばないゲートウェイ。作成したセッションを覚えておき、retrieve では paid にできる */
const createFakeStripe = () => {
  const sessions = new Map<string, CheckoutSessionInfo>();
  const created: { params: CreateCheckoutParams }[] = [];
  const gateway: StripeGateway = {
    async createCheckoutSession(params) {
      created.push({ params });
      // Stripe は同じ冪等キーには同じ応答を返す
      const existing = [...sessions.values()].find((s) => s.requestId === params.requestId);
      if (existing) return existing;
      const id = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`;
      const info: CheckoutSessionInfo = {
        id,
        url: `https://checkout.stripe.com/c/pay/${id}`,
        paymentStatus: 'unpaid',
        clientReferenceId: params.userId,
        amountTotal: params.pack.amount,
        currency: params.pack.currency,
        paymentIntent: null,
        requestId: params.requestId,
      };
      sessions.set(id, info);
      return info;
    },
    async retrieveCheckoutSession(id) {
      const s = sessions.get(id);
      if (!s) throw new Error('No such checkout session');
      return s;
    },
  };
  const markPaid = (id: string) => {
    const s = sessions.get(id)!;
    sessions.set(id, { ...s, paymentStatus: 'paid', paymentIntent: `pi_test_${crypto.randomUUID()}`, url: null });
    return sessions.get(id)!;
  };
  return { gateway, created, sessions, markPaid };
};

const setup = () => {
  const fake = createFakeStripe();
  const app = createApp({ getProvider: () => createMockProvider(), getStripe: () => fake.gateway });
  return { app, fake };
};

const loginCookie = async (userId: string) => `__Host-sid=${await createSession(db, userId, Date.now())}`;

const post = (app: ReturnType<typeof createApp>, path: string, body: unknown, cookie?: string) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    },
    testEnv,
  );

const checkout = (app: ReturnType<typeof createApp>, cookie: string, body: Record<string, unknown> = {}) =>
  post(app, '/api/billing/checkout', { packId: 'pack_200', requestId: crypto.randomUUID(), ...body }, cookie);

const expectBalance = async (userId: string, expected: number) => {
  expect(await getBalance(db, userId)).toBe(expected);
  expect(await ledgerSum(db, userId)).toBe(expected);
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/billing/packs', () => {
  it('設定のパックを返す', async () => {
    const { app } = setup();
    const res = await app.request('/api/billing/packs', {}, testEnv);
    expect(await res.json()).toEqual({ packs: [{ id: 'pack_200', name: 'クレジット 200', credits: 200, amount: 500, currency: 'jpy' }] });
  });
});

describe('本番モード（STRIPE_MODE=live）', () => {
  const liveEnv = { ...testEnv, STRIPE_MODE: 'live' };

  it('packs は live: true を返す（画面のテストモードの表示を消す）', async () => {
    const { app } = setup();
    const res = await app.request('/api/billing/packs', {}, liveEnv);
    expect(await res.json()).toMatchObject({ live: true });
  });

  it('confirm は cs_test_ を 400 にし、cs_live_ は形式の検査を通す', async () => {
    const { app } = setup();
    const cookie = await loginCookie(await createTestUser());
    const confirm = (sessionId: string) =>
      app.request(
        '/api/billing/confirm',
        { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, cookie }, body: JSON.stringify({ sessionId }) },
        liveEnv,
      );
    expect((await confirm('cs_test_abc')).status).toBe(400);
    expect((await confirm('cs_live_abc')).status).toBe(404);
  });
});

describe('POST /api/billing/checkout', () => {
  it('決済画面の URL を返し、Stripe にはサーバの設定の金額と、requestId の冪等キーを渡す', async () => {
    const { app, fake } = setup();
    const user = await createTestUser();
    const requestId = crypto.randomUUID();
    const res = await checkout(app, await loginCookie(user), { requestId });
    expect(res.status).toBe(200);
    const { url } = await res.json<{ url: string }>();
    expect(url.startsWith('https://checkout.stripe.com/')).toBe(true);

    const params = fake.created[0]!.params;
    expect(params).toMatchObject({ requestId, userId: user, pack: { amount: 500, credits: 200, currency: 'jpy' } });
    expect(params.successUrl).toBe(`${ORIGIN}/billing/success?session_id={CHECKOUT_SESSION_ID}`);
    expect(params.cancelUrl).toBe(`${ORIGIN}/billing/cancel`);
    const expiresInMs = params.expiresAt * 1000 - Date.now();
    expect(expiresInMs).toBeGreaterThan(30 * 60 * 1000);
    expect(expiresInMs).toBeLessThanOrEqual(billingConfig.checkoutExpiryMs);

    expect(await getCheckout(db, requestId)).toMatchObject({ status: 'open', user_id: user, amount: 500, credits: 200 });
  });

  it('クライアントが送った金額やクレジット数は無視する', async () => {
    const { app, fake } = setup();
    const user = await createTestUser();
    const requestId = crypto.randomUUID();
    await checkout(app, await loginCookie(user), { requestId, amount: 1, credits: 99999, currency: 'usd' });
    expect(fake.created[0]!.params.pack).toMatchObject({ amount: 500, credits: 200, currency: 'jpy' });
    expect(await getCheckout(db, requestId)).toMatchObject({ amount: 500, credits: 200, currency: 'jpy' });
  });

  it('同じ requestId の再送では、行は1つで、同じ決済画面を返す', async () => {
    const { app, fake } = setup();
    const user = await createTestUser();
    const cookie = await loginCookie(user);
    const requestId = crypto.randomUUID();
    const first = await (await checkout(app, cookie, { requestId })).json<{ url: string }>();
    const second = await checkout(app, cookie, { requestId });
    expect(second.status).toBe(200);
    expect((await second.json<{ url: string }>()).url).toBe(first.url);
    expect(fake.sessions.size).toBe(1);
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM checkout_sessions WHERE id = ?`).bind(requestId).first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it('支払い済みのセッションの requestId を再送すると 409', async () => {
    const { app, fake } = setup();
    const user = await createTestUser();
    const cookie = await loginCookie(user);
    const requestId = crypto.randomUUID();
    await checkout(app, cookie, { requestId });
    fake.markPaid([...fake.sessions.keys()][0]!);
    expect((await checkout(app, cookie, { requestId })).status).toBe(409);
  });

  it('未ログインは 401 で、Stripe を呼ばない', async () => {
    const { app, fake } = setup();
    const res = await post(app, '/api/billing/checkout', { packId: 'pack_200', requestId: crypto.randomUUID() });
    expect(res.status).toBe(401);
    expect(fake.created).toHaveLength(0);
  });

  it.each([
    ['存在しないパック', { packId: 'pack_free' }, 'invalid_pack'],
    ['プロトタイプのプロパティ名', { packId: 'toString' }, 'invalid_pack'],
    ['UUID でない requestId', { requestId: 'abc' }, 'invalid_request_id'],
  ])('%sは 400', async (_, body, error) => {
    const { app, fake } = setup();
    const user = await createTestUser();
    const res = await checkout(app, await loginCookie(user), body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(fake.created).toHaveLength(0);
  });

  it('購入を止められたユーザは 403 で、Stripe を呼ばない', async () => {
    const { app, fake } = setup();
    const user = await createTestUser();
    await db.prepare(`UPDATE users SET purchase_blocked_at = ? WHERE id = ?`).bind(Date.now(), user).run();
    expect((await checkout(app, await loginCookie(user))).status).toBe(403);
    expect(fake.created).toHaveLength(0);
  });

  it('上限を超えると 429', async () => {
    const { app } = setup();
    const user = await createTestUser();
    const cookie = await loginCookie(user);
    for (let i = 0; i < billingConfig.checkoutLimit.max; i++) expect((await checkout(app, cookie)).status).toBe(200);
    expect((await checkout(app, cookie)).status).toBe(429);
  });

  it('Stripe のキーが使えない設定では 503 で、行も作らない', async () => {
    const app = createApp({ getProvider: () => createMockProvider(), getStripe: () => null });
    const user = await createTestUser();
    const requestId = crypto.randomUUID();
    expect((await checkout(app, await loginCookie(user), { requestId })).status).toBe(503);
    expect(await getCheckout(db, requestId)).toBeNull();
  });

  it('本番キーの環境では、既定のゲートウェイが null になり 503', async () => {
    const app = createApp();
    const user = await createTestUser();
    const res = await app.request(
      '/api/billing/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: await loginCookie(user) },
        body: JSON.stringify({ packId: 'pack_200', requestId: crypto.randomUUID() }),
      },
      { ...testEnv, STRIPE_SECRET_KEY: 'sk_live_dummy0123456789' },
    );
    expect(res.status).toBe(503);
  });

  it('Stripe のエラーは 502 で、内部の詳細を返さない', async () => {
    const failing: StripeGateway = {
      createCheckoutSession: async () => {
        throw Object.assign(new Error('Invalid API Key provided: rk_test_****'), { type: 'StripeAuthenticationError' });
      },
      retrieveCheckoutSession: async () => {
        throw new Error('unused');
      },
    };
    const app = createApp({ getProvider: () => createMockProvider(), getStripe: () => failing });
    const user = await createTestUser();
    const res = await checkout(app, await loginCookie(user));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('API Key');
  });
});

describe('POST /api/billing/confirm', () => {
  const startCheckout = async () => {
    const s = setup();
    const user = await createTestUser();
    const cookie = await loginCookie(user);
    const requestId = crypto.randomUUID();
    await checkout(s.app, cookie, { requestId });
    const sessionId = (await getCheckout(db, requestId))!.stripe_session_id!;
    return { ...s, user, cookie, requestId, sessionId };
  };

  it('未払いなら pending で、付与しない', async () => {
    const { app, user, cookie, sessionId } = await startCheckout();
    const res = await post(app, '/api/billing/confirm', { sessionId }, cookie);
    expect(await res.json()).toEqual({ status: 'pending', balance: 0 });
    await expectBalance(user, 0);
  });

  it('Stripe から取得し直したセッションが paid なら付与する。2回目は付与しない', async () => {
    const { app, fake, user, cookie, sessionId } = await startCheckout();
    fake.markPaid(sessionId);
    expect(await (await post(app, '/api/billing/confirm', { sessionId }, cookie)).json()).toEqual({ status: 'paid', balance: 200 });
    expect(await (await post(app, '/api/billing/confirm', { sessionId }, cookie)).json()).toEqual({ status: 'paid', balance: 200 });
    await expectBalance(user, 200);
  });

  it('他人のセッション ID では 404 で、付与しない', async () => {
    const { app, fake, user, sessionId } = await startCheckout();
    fake.markPaid(sessionId);
    const attacker = await createTestUser();
    const res = await post(app, '/api/billing/confirm', { sessionId }, await loginCookie(attacker));
    expect(res.status).toBe(404);
    await expectBalance(user, 0);
    await expectBalance(attacker, 0);
  });

  it('不正な形式のセッション ID は 400、未ログインは 401', async () => {
    const { app, cookie, sessionId } = await startCheckout();
    expect((await post(app, '/api/billing/confirm', { sessionId: 'cs_live_abc' }, cookie)).status).toBe(400);
    expect((await post(app, '/api/billing/confirm', { sessionId })).status).toBe(401);
  });

  it('Webhook と confirm を同時に走らせても、付与は1回', async () => {
    const { app, fake, user, cookie, requestId, sessionId } = await startCheckout();
    const paid = fake.markPaid(sessionId);
    const event = makeEvent('checkout.session.completed', {
      id: sessionId,
      object: 'checkout.session',
      payment_status: 'paid',
      client_reference_id: user,
      amount_total: paid.amountTotal,
      currency: paid.currency,
      payment_intent: paid.paymentIntent,
      metadata: { requestId },
    });
    const results = await Promise.all([
      post(app, '/api/billing/confirm', { sessionId }, cookie),
      postWebhook(app, event, { e: testEnv }),
      post(app, '/api/billing/confirm', { sessionId }, cookie),
      postWebhook(app, event, { e: testEnv }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    await expectBalance(user, 200);
  });
});
