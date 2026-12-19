import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { attachStripeSession, createPendingCheckout, getCheckout } from '../src/billing/checkouts';
import { fulfillCheckout, markExpired, revokeForDispute, revokeForRefund } from '../src/billing/fulfillment';
import { billingConfig, findPack } from '../src/config/billing';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { createTestUser } from './helpers/db';

const db = env.DB;
const pack = findPack('pack_200')!;

const expectBalance = async (userId: string, expected: number) => {
  expect(await getBalance(db, userId)).toBe(expected);
  expect(await ledgerSum(db, userId)).toBe(expected);
};

/** 購入の行を作り、Stripe のセッション ID を記録した状態にする */
const openCheckout = async (userId: string) => {
  const id = crypto.randomUUID();
  const created = await createPendingCheckout(db, { id, userId, pack, now: Date.now() });
  if (!created.ok) throw new Error(created.reason);
  const sessionId = `cs_test_${crypto.randomUUID()}`;
  await attachStripeSession(db, id, sessionId);
  return { id, sessionId, paymentIntent: `pi_test_${crypto.randomUUID()}` };
};

const paidParams = (userId: string, c: { sessionId: string; id: string; paymentIntent: string }) => ({
  stripeSessionId: c.sessionId,
  requestId: c.id,
  userId,
  amountTotal: pack.amount,
  currency: pack.currency,
  paymentIntent: c.paymentIntent,
  now: Date.now(),
});

describe('createPendingCheckout', () => {
  it('pending の行を作り、金額とクレジット数はサーバの設定から取る', async () => {
    const user = await createTestUser();
    const id = crypto.randomUUID();
    const r = await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    expect(r.ok).toBe(true);
    const row = await getCheckout(db, id);
    expect(row).toMatchObject({ status: 'pending', credits: 200, amount: 500, currency: 'jpy', user_id: user });
  });

  it('同じ requestId の再送は既存の行を返す。別のユーザが同じ requestId を使うと conflict', async () => {
    const user = await createTestUser();
    const other = await createTestUser();
    const id = crypto.randomUUID();
    await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    const again = await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    expect(again).toMatchObject({ ok: true, created: false });
    expect(await createPendingCheckout(db, { id, userId: other, pack, now: Date.now() })).toEqual({
      ok: false,
      reason: 'conflict',
    });
  });

  it('上限を超える作成は、同時に要求されても rate_limited になる', async () => {
    const user = await createTestUser();
    const { max } = billingConfig.checkoutLimit;
    const now = Date.now();
    const results = await Promise.all(
      Array.from({ length: max + 3 }, () => createPendingCheckout(db, { id: crypto.randomUUID(), userId: user, pack, now })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(max);
    expect(results.filter((r) => !r.ok && r.reason === 'rate_limited')).toHaveLength(3);
  });

  it('購入を止められたユーザは blocked', async () => {
    const user = await createTestUser();
    await db.prepare(`UPDATE users SET purchase_blocked_at = ? WHERE id = ?`).bind(Date.now(), user).run();
    expect(await createPendingCheckout(db, { id: crypto.randomUUID(), userId: user, pack, now: Date.now() })).toEqual({
      ok: false,
      reason: 'blocked',
    });
  });
});

describe('fulfillCheckout', () => {
  it('支払い済みのセッションで1回だけ付与し、2回目は already', async () => {
    const user = await createTestUser({ balance: 3 });
    const c = await openCheckout(user);
    expect(await fulfillCheckout(db, paidParams(user, c))).toBe('granted');
    expect(await fulfillCheckout(db, paidParams(user, c))).toBe('already');
    await expectBalance(user, 203);
    expect(await getCheckout(db, c.id)).toMatchObject({ status: 'paid', payment_intent: c.paymentIntent });
  });

  it('同じセッションを5件同時に処理しても、付与は1回', async () => {
    const user = await createTestUser();
    const c = await openCheckout(user);
    const results = await Promise.all(Array.from({ length: 5 }, () => fulfillCheckout(db, paidParams(user, c))));
    expect(results.filter((r) => r === 'granted')).toHaveLength(1);
    await expectBalance(user, 200);
  });

  it.each([
    ['ユーザ', { userId: 'someone-else' }],
    ['金額', { amountTotal: 1 }],
    ['通貨', { currency: 'usd' }],
  ])('%sが記録と違えば付与しない', async (_, override) => {
    const user = await createTestUser();
    const c = await openCheckout(user);
    expect(await fulfillCheckout(db, { ...paidParams(user, c), ...override })).toBe('mismatch');
    await expectBalance(user, 0);
  });

  it('記録にないセッションは not_found', async () => {
    const user = await createTestUser();
    expect(
      await fulfillCheckout(db, {
        ...paidParams(user, { sessionId: 'cs_test_unknown', id: crypto.randomUUID(), paymentIntent: 'pi_x' }),
      }),
    ).toBe('not_found');
  });

  it('セッション ID の記録前に届いても、metadata の requestId で見つけて付与する', async () => {
    const user = await createTestUser();
    const id = crypto.randomUUID();
    await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    const c = { id, sessionId: `cs_test_${crypto.randomUUID()}`, paymentIntent: 'pi_test_late' };
    expect(await fulfillCheckout(db, paidParams(user, c))).toBe('granted');
    expect(await getCheckout(db, id)).toMatchObject({ stripe_session_id: c.sessionId, status: 'paid' });
    await expectBalance(user, 200);
  });

  it('expired になったあとに届いた支払いも付与する（お金は受け取っているため）', async () => {
    const user = await createTestUser();
    const c = await openCheckout(user);
    await markExpired(db, c.sessionId);
    expect((await getCheckout(db, c.id))?.status).toBe('expired');
    expect(await fulfillCheckout(db, paidParams(user, c))).toBe('granted');
    await expectBalance(user, 200);
  });
});

describe('revokeForRefund', () => {
  const paidCheckout = async (balance: number) => {
    const user = await createTestUser({ balance });
    const c = await openCheckout(user);
    await fulfillCheckout(db, paidParams(user, c));
    return { user, ...c };
  };

  it('部分返金を2回（重複を含む）処理しても、累計に応じた量だけ差し引く', async () => {
    const { user, paymentIntent } = await paidCheckout(0);
    // 500円のうち100円を返金 → 200 × 100/500 = 40
    expect(await revokeForRefund(db, { paymentIntent, amountRefunded: 100, now: Date.now() })).toBe('revoked');
    expect(await revokeForRefund(db, { paymentIntent, amountRefunded: 100, now: Date.now() })).toBe('nothing');
    await expectBalance(user, 160);
    // 累計250円 → 100（差分の60だけ引く）
    expect(await revokeForRefund(db, { paymentIntent, amountRefunded: 250, now: Date.now() })).toBe('revoked');
    await expectBalance(user, 100);
    // 順序が入れ替わって古い累計（100円）が遅れて届いても、何もしない
    expect(await revokeForRefund(db, { paymentIntent, amountRefunded: 100, now: Date.now() })).toBe('nothing');
    await expectBalance(user, 100);
  });

  it('同じ返金を同時に処理しても、差し引きは1回', async () => {
    const { user, paymentIntent } = await paidCheckout(0);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => revokeForRefund(db, { paymentIntent, amountRefunded: 500, now: Date.now() })),
    );
    expect(results.filter((r) => r === 'revoked')).toHaveLength(1);
    await expectBalance(user, 0);
  });

  it('残高が足りなければ0で止め、取り戻せなかった分を記録する', async () => {
    const { user, id, paymentIntent } = await paidCheckout(0);
    // 付与された200のうち150を使った状態にする
    await db.prepare(`UPDATE credit_balances SET balance = 50 WHERE user_id = ?`).bind(user).run();
    await db
      .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, -150, 'admin_adjust', ?, ?)`)
      .bind(user, `test-use-${id}`, Date.now())
      .run();

    expect(await revokeForRefund(db, { paymentIntent, amountRefunded: 500, now: Date.now() })).toBe('revoked');
    await expectBalance(user, 0);
    expect(await getCheckout(db, id)).toMatchObject({ revoked_credits: 200, unrecovered_credits: 150 });
  });

  it('付与前（payment_intent が未記録）の返金は not_found（呼び出し側で再送させる）', async () => {
    expect(await revokeForRefund(db, { paymentIntent: 'pi_test_unknown', amountRefunded: 500, now: Date.now() })).toBe(
      'not_found',
    );
  });
});

describe('revokeForDispute', () => {
  it('全量を差し引き、以後の購入を止める。重複しても差し引きは1回', async () => {
    const user = await createTestUser({ balance: 10 });
    const c = await openCheckout(user);
    await fulfillCheckout(db, paidParams(user, c));
    expect(await revokeForDispute(db, { paymentIntent: c.paymentIntent, now: Date.now() })).toBe('revoked');
    expect(await revokeForDispute(db, { paymentIntent: c.paymentIntent, now: Date.now() })).toBe('nothing');
    await expectBalance(user, 10);
    expect(await createPendingCheckout(db, { id: crypto.randomUUID(), userId: user, pack, now: Date.now() })).toEqual({
      ok: false,
      reason: 'blocked',
    });
  });

  it('部分返金のあとのチャージバックでは、残りだけを差し引く', async () => {
    const user = await createTestUser();
    const c = await openCheckout(user);
    await fulfillCheckout(db, paidParams(user, c));
    await revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: 100, now: Date.now() });
    await revokeForDispute(db, { paymentIntent: c.paymentIntent, now: Date.now() });
    await expectBalance(user, 0);
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: 200, unrecovered_credits: 0 });
  });
});

describe('credit_ledger の作り直し（0002）', () => {
  it('purchase_revoke を受け付け、未知の reason と (reason, ref) の重複は拒否する', async () => {
    const user = await createTestUser();
    const ins = (reason: string, ref: string) =>
      db
        .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, 0, ?, ?, 0)`)
        .bind(user, reason, ref)
        .run();
    const ref = `t-${crypto.randomUUID()}`;
    await expect(ins('purchase_revoke', ref)).resolves.toBeTruthy();
    await expect(ins('purchase_revoke', ref)).rejects.toThrow();
    await expect(ins('unknown_reason', `t-${crypto.randomUUID()}`)).rejects.toThrow();
  });
});
