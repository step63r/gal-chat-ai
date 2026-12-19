import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import migration0006 from '../migrations/0006_credit_lots.sql?raw';
import { findOrCreateUser } from '../src/auth/users';
import { attachStripeSession, createPendingCheckout, getCheckout } from '../src/billing/checkouts';
import { fulfillCheckout, revokeForDispute, revokeForRefund } from '../src/billing/fulfillment';
import { findPack } from '../src/config/billing';
import { creditConfig } from '../src/config/credits';
import {
  expireDueLots,
  expireLotsForUser,
  expiresAtFor,
  listUsableLots,
  lotSum,
  usableThrough,
} from '../src/credits/expiry';
import { completeChat, getBalance, ledgerSum, refundChat, reserveChat } from '../src/credits/ledger';
import { createAuthTestApp, login, uniqueEmail } from './helpers/auth';
import { ORIGIN } from './helpers/auth';
import { createTestUser } from './helpers/db';

const db = env.DB;
const DAY = 24 * 60 * 60_000;
const rid = () => crypto.randomUUID();
const pack = findPack('pack_200')!;

/** 残高 ＝ 台帳の合計 ＝ ロットの残りの合計（設計 1章の不変条件） */
const expectInvariant = async (userId: string, balance?: number) => {
  const b = await getBalance(db, userId);
  expect(await ledgerSum(db, userId)).toBe(b);
  expect(await lotSum(db, userId)).toBe(b);
  if (balance !== undefined) expect(b).toBe(balance);
};

/** 期限を指定してロットを足す（管理者の調整と同じ形：残高・台帳・ロットを1つの batch で書く） */
const addLot = async (userId: string, amount: number, expiresAt: number) => {
  const id = `test-lot:${crypto.randomUUID()}`;
  const now = Date.now();
  await db.batch([
    db.prepare(`UPDATE credit_balances SET balance = balance + ? WHERE user_id = ?`).bind(amount, userId),
    db
      .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, 'admin_adjust', ?, ?)`)
      .bind(userId, amount, id, now),
    db
      .prepare(
        `INSERT INTO credit_lots (id, user_id, source, granted, remaining, expires_at, created_at)
         VALUES (?, ?, 'admin_adjust', ?, ?, ?, ?)`,
      )
      .bind(id, userId, amount, amount, expiresAt, now),
  ]);
  return id;
};

const lot = (id: string) =>
  db
    .prepare(`SELECT remaining, expires_at AS expiresAt, expired_credits AS expired FROM credit_lots WHERE id = ?`)
    .bind(id)
    .first<{ remaining: number; expiresAt: number; expired: number }>();
const lotIdOf = async (requestId: string) =>
  (await db.prepare(`SELECT lot_id FROM chat_requests WHERE id = ?`).bind(requestId).first<{ lot_id: string | null }>())
    ?.lot_id;
const expireRows = (userId: string) =>
  db
    .prepare(`SELECT delta, ref FROM credit_ledger WHERE user_id = ? AND reason = 'expire' ORDER BY id`)
    .bind(userId)
    .all<{ delta: number; ref: string }>()
    .then((r) => r.results);

const reserve = (userId: string, requestId = rid(), isAdmin = false) =>
  reserveChat(db, { requestId, userId, isAdmin, now: Date.now() }).then((r) => ({ ...r, requestId }));

describe('expiresAtFor / usableThrough（設計 3.1、0章 #3）', () => {
  it.each([
    // [付与した時刻（UTC）, 失効する時刻（UTC）, 使える最後の日（日本時間）]
    ['日本時間 15:00 の購入', '2026-12-19T06:00:00Z', '2027-06-18T15:00:00Z', '2027-06-18'],
    ['日本時間 23:59 の購入は、その日付で数える', '2026-12-19T14:59:59Z', '2027-06-18T15:00:00Z', '2027-06-18'],
    ['UTC では前日でも、日本時間で日付が変わっていれば翌日で数える', '2026-12-19T15:00:00Z', '2027-06-19T15:00:00Z', '2027-06-19'],
    ['年をまたぐ', '2026-07-15T03:00:00Z', '2027-01-14T15:00:00Z', '2027-01-14'],
    ['6か月後に同じ日付がない（8月31日 → 2月末まで）', '2026-08-31T03:00:00Z', '2027-02-28T15:00:00Z', '2027-02-28'],
    ['うるう年の2月', '2027-08-31T03:00:00Z', '2028-02-29T15:00:00Z', '2028-02-29'],
    ['うるう年の2月29日がある日付', '2027-08-29T03:00:00Z', '2028-02-28T15:00:00Z', '2028-02-28'],
  ])('%s', (_, granted, expires, through) => {
    const at = expiresAtFor(Date.parse(granted));
    expect(new Date(at).toISOString()).toBe(new Date(expires).toISOString());
    expect(usableThrough(at)).toBe(through);
  });

  it('どの時刻に付与しても、期限は付与から6か月を超えない（短い側でも180日以上）', () => {
    for (let t = Date.parse('2026-01-01T00:00:00Z'); t < Date.parse('2028-12-31T00:00:00Z'); t += 0.37 * DAY) {
      const at = expiresAtFor(t);
      const granted = new Date(t + 9 * 3600_000);
      const sixMonthsLater = Date.UTC(granted.getUTCFullYear(), granted.getUTCMonth() + 6, granted.getUTCDate()) - 9 * 3600_000;
      expect(at).toBeLessThanOrEqual(sixMonthsLater + DAY);
      expect(at - t).toBeLessThanOrEqual(184 * DAY);
      expect(at - t).toBeGreaterThanOrEqual(180 * DAY);
    }
  });
});

describe('付与のロット（設計 3.2）', () => {
  it('無償配布は、付与と同じ batch で6か月の期限のロットになる（0章 #1）', async () => {
    const now = Date.now();
    const { user, granted } = await findOrCreateUser(db, uniqueEmail(), `ip-${crypto.randomUUID()}`, now, {
      termsVersion: 'test',
    });
    expect(granted).toBe(true);
    expect(await lot(`signup:${user.id}`)).toMatchObject({
      remaining: creditConfig.signupGrant,
      expiresAt: expiresAtFor(now),
    });
    await expectInvariant(user.id, creditConfig.signupGrant);
  });

  it('無償配布をしなかったアカウント（IP の上限）には、ロットを作らない', async () => {
    const ip = `ip-${crypto.randomUUID()}`;
    const users = [];
    for (let i = 0; i < 4; i++) users.push(await findOrCreateUser(db, uniqueEmail(), ip, Date.now(), { termsVersion: 'test' }));
    const withheld = users.find((u) => !u.granted);
    expect(withheld).toBeDefined();
    expect(await lot(`signup:${withheld!.user.id}`)).toBeNull();
    for (const u of users) await expectInvariant(u.user.id);
  });

  it('購入は、付与した時刻から数えた期限のロットになる。同時に5回処理してもロットは1つ', async () => {
    const user = await createTestUser();
    const id = rid();
    const created = await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    if (!created.ok) throw new Error(created.reason);
    const sessionId = `cs_test_${crypto.randomUUID()}`;
    await attachStripeSession(db, id, sessionId);
    const now = Date.now();
    const params = {
      stripeSessionId: sessionId,
      requestId: id,
      userId: user,
      amountTotal: pack.amount,
      currency: pack.currency,
      paymentIntent: `pi_test_${crypto.randomUUID()}`,
      now,
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => fulfillCheckout(db, params)));
    expect(results.filter((r) => r === 'granted')).toHaveLength(1);
    expect(await lot(`purchase:${id}`)).toMatchObject({ remaining: pack.credits, expiresAt: expiresAtFor(now) });
    const lots = await db.prepare(`SELECT COUNT(*) AS n FROM credit_lots WHERE user_id = ?`).bind(user).first<{ n: number }>();
    expect(lots?.n).toBe(1);
    await expectInvariant(user, pack.credits);
  });
});

describe('会話の予約・返却とロット（設計 3.3）', () => {
  it('期限の近いロットから引き、予約の行に引いたロットを記録する', async () => {
    const user = await createTestUser();
    const later = await addLot(user, 5, Date.now() + 100 * DAY);
    const sooner = await addLot(user, 5, Date.now() + 10 * DAY);
    const r = await reserve(user);
    expect(r.ok).toBe(true);
    expect(await lotIdOf(r.requestId)).toBe(sooner);
    expect((await lot(sooner))?.remaining).toBe(4);
    expect((await lot(later))?.remaining).toBe(5);
    await expectInvariant(user, 9);
  });

  it('期限の近いロットを使い切ったら、次のロットから引く', async () => {
    const user = await createTestUser();
    const sooner = await addLot(user, 1, Date.now() + 10 * DAY);
    const later = await addLot(user, 3, Date.now() + 100 * DAY);
    const first = await reserve(user);
    await completeChat(db, { requestId: first.requestId, now: Date.now() });
    const second = await reserve(user);
    expect(await lotIdOf(first.requestId)).toBe(sooner);
    expect(await lotIdOf(second.requestId)).toBe(later);
    await expectInvariant(user, 2);
  });

  it('期限を過ぎたロットは、定期処理の前でも使えず、予約の前に失効して台帳に載る', async () => {
    const user = await createTestUser();
    const expired = await addLot(user, 3, Date.now() - 1000);
    const valid = await addLot(user, 2, Date.now() + 10 * DAY);
    const r = await reserve(user);
    expect(r.ok).toBe(true);
    expect(await lotIdOf(r.requestId)).toBe(valid);
    expect(await lot(expired)).toMatchObject({ remaining: 0, expired: 3 });
    expect(await expireRows(user)).toEqual([{ delta: -3, ref: `${expired}:3` }]);
    await expectInvariant(user, 1);
  });

  it('期限を過ぎたロットしかなければ insufficient で、予約の行は作らない', async () => {
    const user = await createTestUser();
    await addLot(user, 3, Date.now() - 1000);
    const r = await reserve(user);
    expect(r).toMatchObject({ ok: false, reason: 'insufficient' });
    expect(await db.prepare(`SELECT 1 FROM chat_requests WHERE id = ?`).bind(r.requestId).first()).toBeNull();
    await expectInvariant(user, 0);
  });

  it('返却は、引いたロットへ戻す', async () => {
    const user = await createTestUser();
    const sooner = await addLot(user, 2, Date.now() + 10 * DAY);
    await addLot(user, 2, Date.now() + 100 * DAY);
    const r = await reserve(user);
    expect(await refundChat(db, { requestId: r.requestId, now: Date.now() })).toBe(true);
    expect((await lot(sooner))?.remaining).toBe(2);
    await expectInvariant(user, 4);
  });

  it('予約のあとにロットが失効しても、返却した分は次の失効で改めて台帳に載る', async () => {
    const user = await createTestUser();
    const id = await addLot(user, 2, Date.now() + 10 * DAY);
    const r = await reserve(user);
    // 予約中に期限が来たことにする
    await db.prepare(`UPDATE credit_lots SET expires_at = ? WHERE id = ?`).bind(Date.now() - 1, id).run();
    expect(await expireLotsForUser(db, user, Date.now())).toBe(1);
    await expectInvariant(user, 0);
    expect(await refundChat(db, { requestId: r.requestId, now: Date.now() })).toBe(true);
    await expectInvariant(user, 1);
    expect(await expireLotsForUser(db, user, Date.now())).toBe(1);
    expect(await expireRows(user)).toEqual([
      { delta: -1, ref: `${id}:1` },
      { delta: -1, ref: `${id}:2` },
    ]);
    await expectInvariant(user, 0);
  });

  it('同時に5件予約しても、成功は1件で、ロットも残高もマイナスにならない', async () => {
    const user = await createTestUser();
    await addLot(user, 1, Date.now() + 10 * DAY);
    const results = await Promise.all(Array.from({ length: 5 }, () => reserve(user)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    await expectInvariant(user, 0);
  });

  it('管理者の会話はロットを使わない', async () => {
    const user = await createTestUser({ role: 'admin' });
    const r = await reserve(user, rid(), true);
    expect(r.ok).toBe(true);
    expect(await lotIdOf(r.requestId)).toBeNull();
    await expectInvariant(user, 0);
  });
});

describe('失効（設計 3.5）', () => {
  it('同じロットの失効を同時に5回走らせても、台帳は1行で、残高は1回だけ減る', async () => {
    const user = await createTestUser();
    const id = await addLot(user, 7, Date.now() - 1000);
    await addLot(user, 2, Date.now() + 10 * DAY);
    const counts = await Promise.all(Array.from({ length: 5 }, () => expireLotsForUser(db, user, Date.now())));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await expireRows(user)).toEqual([{ delta: -7, ref: `${id}:7` }]);
    await expectInvariant(user, 2);
  });

  it('期限前のロットは失効させない', async () => {
    const user = await createTestUser();
    await addLot(user, 3, Date.now() + 1000);
    expect(await expireLotsForUser(db, user, Date.now())).toBe(0);
    await expectInvariant(user, 3);
  });

  it('定期処理は、1回あたり上限の数までを期限の古い順に失効させ、残りは次の回に回す', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const users = [];
    for (let i = 0; i < creditConfig.expireLotsPerRun + 4; i++) {
      const user = await createTestUser();
      await addLot(user, 1, Date.now() - 1000 - i);
      users.push(user);
    }
    const due = async () =>
      (
        await db
          .prepare(`SELECT COUNT(*) AS n FROM credit_lots WHERE remaining > 0 AND expires_at <= ?`)
          .bind(Date.now())
          .first<{ n: number }>()
      )?.n ?? 0;
    const before = await due();
    expect(await expireDueLots(db, Date.now())).toBe(Math.min(before, creditConfig.expireLotsPerRun));
    while ((await due()) > 0) await expireDueLots(db, Date.now());
    for (const u of users) await expectInvariant(u, 0);
    vi.restoreAllMocks();
  });
});

describe('返金・チャージバックとロット（設計 3.4、0章 #2）', () => {
  const buy = async (user: string) => {
    const id = rid();
    const created = await createPendingCheckout(db, { id, userId: user, pack, now: Date.now() });
    if (!created.ok) throw new Error(created.reason);
    const sessionId = `cs_test_${crypto.randomUUID()}`;
    await attachStripeSession(db, id, sessionId);
    const paymentIntent = `pi_test_${crypto.randomUUID()}`;
    await fulfillCheckout(db, {
      stripeSessionId: sessionId,
      requestId: id,
      userId: user,
      amountTotal: pack.amount,
      currency: pack.currency,
      paymentIntent,
      now: Date.now(),
    });
    return { id, paymentIntent };
  };
  const useCredits = async (user: string, n: number) => {
    for (let i = 0; i < n; i++) {
      const r = await reserve(user);
      if (!r.ok) throw new Error('reserve failed');
      await completeChat(db, { requestId: r.requestId, now: Date.now() });
    }
  };

  it('その購入のロットから先に引く（期限の近いほかのロットは残す）', async () => {
    const user = await createTestUser();
    const other = await addLot(user, 10, Date.now() + 10 * DAY);
    const c = await buy(user);
    expect(await revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() })).toBe(
      'revoked',
    );
    expect((await lot(`purchase:${c.id}`))?.remaining).toBe(0);
    expect((await lot(other))?.remaining).toBe(10);
    await expectInvariant(user, 10);
  });

  it('その購入のロットが足りなければ、ほかのロットから期限の近い順に引く（残高全体から取り戻す）', async () => {
    const user = await createTestUser();
    const c = await buy(user);
    const far = await addLot(user, 5, Date.now() + 300 * DAY);
    const near = await addLot(user, 5, Date.now() + 250 * DAY);
    // 購入のロット（期限が最も近い）から3つ使う
    await useCredits(user, 3);
    expect((await lot(`purchase:${c.id}`))?.remaining).toBe(pack.credits - 3);
    await revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() });
    expect((await lot(`purchase:${c.id}`))?.remaining).toBe(0);
    expect((await lot(near))?.remaining).toBe(2);
    expect((await lot(far))?.remaining).toBe(5);
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: pack.credits, unrecovered_credits: 0 });
    await expectInvariant(user, 7);
  });

  it('残高全体でも足りなければ0で止め、取り戻せなかった分を記録する', async () => {
    const user = await createTestUser();
    const c = await buy(user);
    await useCredits(user, 4);
    // 残りを失効させて、残高を0にする
    await db.prepare(`UPDATE credit_lots SET expires_at = ? WHERE user_id = ?`).bind(Date.now() - 1, user).run();
    await expireLotsForUser(db, user, Date.now());
    await revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() });
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: pack.credits, unrecovered_credits: pack.credits });
    await expectInvariant(user, 0);
  });

  it('全額の返金のあとのチャージバックは、差し引く量がなくても購入を止める', async () => {
    const user = await createTestUser();
    const c = await buy(user);
    await revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() });
    expect(await revokeForDispute(db, { paymentIntent: c.paymentIntent, now: Date.now() })).toBe('nothing');
    const blocked = await db.prepare(`SELECT purchase_blocked_at FROM users WHERE id = ?`).bind(user).first<{
      purchase_blocked_at: number | null;
    }>();
    expect(blocked?.purchase_blocked_at).not.toBeNull();
    await expectInvariant(user, 0);
  });

  it('同じ返金を同時に処理しても、差し引きは1回で、不変条件が保たれる', async () => {
    const user = await createTestUser();
    await addLot(user, 3, Date.now() + 10 * DAY);
    const c = await buy(user);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() }),
      ),
    );
    expect(results.filter((r) => r === 'revoked')).toHaveLength(1);
    await expectInvariant(user, 3);
  });

  /**
   * batch の直前に処理を差し込める D1。読んでから書くまでの間に別の処理が割り込む状況を、確実に再現するため
   * （Promise.all だけでは、workerd の D1 で読み書きが交互に並ぶとは限らない）
   */
  const interceptingDb = (beforeBatch: () => Promise<void>): D1Database =>
    ({
      prepare: (q: string) => db.prepare(q),
      batch: async (statements: D1PreparedStatement[]) => {
        await beforeBatch();
        return db.batch(statements);
      },
    }) as unknown as D1Database;

  it('2つの差し引きが同じ状態を読んでも、差し引きは1回（読んだ累計が変わっていたら書かない）', async () => {
    const user = await createTestUser();
    await addLot(user, 3, Date.now() + 10 * DAY);
    const c = await buy(user);
    // 両方が読み終えるまで、どちらの batch も待たせる
    let arrived = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => (release = r));
    const barrier = interceptingDb(async () => {
      if (++arrived === 2) release();
      await bothRead;
    });
    const params = { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() };
    const results = await Promise.all([revokeForRefund(barrier, params), revokeForRefund(barrier, params)]);
    expect(results.filter((r) => r === 'revoked')).toHaveLength(1);
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: pack.credits, unrecovered_credits: 0 });
    await expectInvariant(user, 3);
  });

  it('累計の違う2つの部分返金が同じ状態を読んでも、差し引くのは大きいほうの累計の分だけ', async () => {
    const user = await createTestUser();
    await addLot(user, 50, Date.now() + 300 * DAY);
    const c = await buy(user);
    let arrived = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => (release = r));
    const barrier = interceptingDb(async () => {
      if (++arrived === 2) release();
      await bothRead;
    });
    // 500円のうち100円（→40）と250円（→100）の返金の通知が、同時に処理される
    await Promise.all([
      revokeForRefund(barrier, { paymentIntent: c.paymentIntent, amountRefunded: 100, now: Date.now() }),
      revokeForRefund(barrier, { paymentIntent: c.paymentIntent, amountRefunded: 250, now: Date.now() }),
    ]);
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: 100, unrecovered_credits: 0 });
    await expectInvariant(user, 50 + pack.credits - 100);
  });

  it('読んでから書くまでに会話の予約でロットが減っていたら、巻き戻して読み直す', async () => {
    const user = await createTestUser();
    const c = await buy(user);
    // 購入のロットだけの状態で、差し引きの batch の直前に1回だけ予約を割り込ませる
    let interrupted = false;
    const racing = interceptingDb(async () => {
      if (interrupted) return;
      interrupted = true;
      const r = await reserve(user);
      expect(r.ok).toBe(true);
    });
    expect(
      await revokeForRefund(racing, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() }),
    ).toBe('revoked');
    // 予約で1つ使われたので、取り戻せたのは199、残りの1は取り戻せなかった分になる
    expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: pack.credits, unrecovered_credits: 1 });
    await expectInvariant(user, 0);
  });

  it('会話の予約と並行して差し引いても、不変条件が保たれる', async () => {
    for (let round = 0; round < 5; round++) {
      const user = await createTestUser();
      await addLot(user, 2, Date.now() + 10 * DAY);
      const c = await buy(user);
      const [refund, r] = await Promise.all([
        revokeForRefund(db, { paymentIntent: c.paymentIntent, amountRefunded: pack.amount, now: Date.now() }),
        reserve(user),
      ]);
      expect(refund).toBe('revoked');
      expect(r.ok).toBe(true);
      await expectInvariant(user, 1);
      expect(await getCheckout(db, c.id)).toMatchObject({ revoked_credits: pack.credits, unrecovered_credits: 0 });
    }
  });
});

describe('残高と期限の表示（設計 3.6）', () => {
  const app = createAuthTestApp();
  const get = (path: string, sid?: string) =>
    app.request(path, { headers: sid ? { cookie: `__Host-sid=${sid}`, origin: ORIGIN } : { origin: ORIGIN } }, {
      ...env,
      APP_ORIGIN: ORIGIN,
    });

  it('GET /api/credits は、使える最後の日ごとの残りを、期限の近い順に返す', async () => {
    const email = uniqueEmail();
    const sid = await login(app, email);
    const user = await db.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<{ id: string }>();
    const signup = await lot(`signup:${user!.id}`);
    const far = Date.parse('2099-01-01T15:00:00Z');
    await addLot(user!.id, 5, far);
    await addLot(user!.id, 2, far);
    await addLot(user!.id, 4, Date.now() - 1000);

    const res = await get('/api/credits', sid);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { balance: number; lots: unknown[] };
    expect(body).toEqual({
      balance: creditConfig.signupGrant + 7,
      lots: [
        { remaining: creditConfig.signupGrant, usableThrough: usableThrough(signup!.expiresAt) },
        { remaining: 7, usableThrough: '2099-01-01' },
      ],
    });
    await expectInvariant(user!.id, creditConfig.signupGrant + 7);
  });

  it('GET /api/credits はログインが必要', async () => {
    expect((await get('/api/credits')).status).toBe(401);
  });

  it('GET /api/me の残高は、期限を過ぎた分を含まない', async () => {
    const email = uniqueEmail();
    const sid = await login(app, email);
    await db
      .prepare(`UPDATE credit_lots SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)`)
      .bind(Date.now() - 1, email)
      .run();
    const body = (await (await get('/api/me', sid)).json()) as { balance: number };
    expect(body.balance).toBe(0);
  });

  it('listUsableLots は、残りのないロットと期限を過ぎたロットを出さない', async () => {
    const user = await createTestUser();
    await addLot(user, 1, Date.now() - 1000);
    const id = await addLot(user, 1, Date.now() + DAY);
    await db.prepare(`UPDATE credit_lots SET remaining = 0 WHERE id = ?`).bind(id).run();
    expect(await listUsableLots(db, user, Date.now())).toEqual([]);
  });
});

describe('マイグレーション 0006', () => {
  it('台帳は expire を受け付け、未知の reason は拒否する', async () => {
    const user = await createTestUser();
    await db
      .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, 0, 'expire', ?, 0)`)
      .bind(user, `t-${user}`)
      .run();
    await expect(
      db
        .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, 0, 'unknown', ?, 0)`)
        .bind(user, `u-${user}`)
        .run(),
    ).rejects.toThrow();
  });

  it('既存の残高を、ひとまとまりのロットにする（0章 #5）', async () => {
    // ロットのない残高（0006 より前のデータ）を作り、マイグレーションの最後の INSERT だけを実行し直す
    const user = await createTestUser();
    await db.batch([
      db.prepare(`UPDATE credit_balances SET balance = 12 WHERE user_id = ?`).bind(user),
      db
        .prepare(`INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, 12, 'admin_adjust', ?, 0)`)
        .bind(user, `old-${user}`),
    ]);
    const backfill = migration0006.slice(migration0006.lastIndexOf('INSERT INTO credit_lots'));
    await db.prepare(`${backfill.trim().replace(/;$/, '')} AND user_id = ?`).bind(user).run();

    const row = await lot(`migration:${user}`);
    expect(row?.remaining).toBe(12);
    expect(row!.expiresAt - Date.now()).toBeGreaterThan(182 * DAY);
    expect(row!.expiresAt - Date.now()).toBeLessThanOrEqual(183 * DAY);
    await expectInvariant(user, 12);
  });
});
