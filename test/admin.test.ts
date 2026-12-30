import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSummary } from '../src/admin/queries';
import type { AdminSummary, AdminUsers } from '../src/admin/types';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { adminConfig } from '../src/config/admin';
import { providerFromEnv } from '../src/llm';

const app = createApp({ getProvider: providerFromEnv });
const db = env.DB;
const PATHS = ['/api/admin/summary', '/api/admin/users'];
const DAY_MS = 24 * 60 * 60_000;
const jst = (text: string) => Date.parse(`${text}+09:00`);

// 集計は DB 全体を読むので、テストごとに空にする
beforeEach(async () => {
  await db.batch(
    [
      'sessions',
      'chat_requests',
      'checkout_sessions',
      'credit_lots',
      'credit_ledger',
      'credit_balances',
      'funnel_daily',
      'daily_usage',
      'system_flags',
      'users',
    ].map((table) => db.prepare(`DELETE FROM ${table}`)),
  );
});

interface UserOptions {
  role?: 'user' | 'admin';
  status?: 'active' | 'suspended';
  isTest?: boolean;
  createdAt?: number;
  source?: string | null;
  campaign?: string | null;
}

const addUser = async (opts: UserOptions = {}) => {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO users (id, email, user_name, role, status, is_test, created_at, signup_source, signup_campaign)
       VALUES (?, ?, 'ひみつの呼び名', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      `secret-${id}@example.com`,
      opts.role ?? 'user',
      opts.status ?? 'active',
      opts.isTest ? 1 : 0,
      opts.createdAt ?? Date.now(),
      opts.source ?? null,
      opts.campaign ?? null,
    )
    .run();
  return id;
};

const addChats = async (userId: string, count: number, at = Date.now(), status = 'completed', stopReason = 'end_turn') => {
  for (let i = 0; i < count; i++) {
    await db
      .prepare(
        `INSERT INTO chat_requests (id, user_id, status, charged, lease_expires_at, stop_reason, created_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), userId, status, at, stopReason, at)
      .run();
  }
};

const addCheckout = async (
  userId: string,
  opts: { status?: string; amount?: number; at?: number; unrecovered?: number } = {},
) => {
  const at = opts.at ?? Date.now();
  const status = opts.status ?? 'paid';
  await db
    .prepare(
      `INSERT INTO checkout_sessions
         (id, user_id, pack_id, credits, amount, currency, status, unrecovered_credits, created_at, paid_at)
       VALUES (?, ?, 'p', 10, ?, 'jpy', ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, opts.amount ?? 500, status, opts.unrecovered ?? 0, at, status === 'paid' ? at : null)
    .run();
};

const cookieFor = async (userId: string) => `__Host-sid=${await createSession(db, userId, Date.now())}`;

const get = (path: string, cookie = '', headers: Record<string, string> = {}) =>
  app.request(path, { headers: { cookie, ...headers } }, env);

const adminCookie = async () => cookieFor(await addUser({ role: 'admin' }));

const summaryOf = async (cookie: string, query = '') => {
  const res = await get(`/api/admin/summary${query}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as AdminSummary;
};

const usersOf = async (cookie: string, query = '') => {
  const res = await get(`/api/admin/users${query}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as AdminUsers;
};

const expectNotFound = async (res: Response) => {
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
};

describe('権限', () => {
  it.each(PATHS)('%s：未ログイン、一般の利用者、停止中の管理者は 404', async (path) => {
    await expectNotFound(await get(path));
    await expectNotFound(await get(path, await cookieFor(await addUser())));
    await expectNotFound(await get(path, await cookieFor(await addUser({ role: 'admin', status: 'suspended' }))));
  });

  it.each(PATHS)('%s：ログイン中に role を戻すと、次のリクエストから 404', async (path) => {
    const id = await addUser({ role: 'admin' });
    const cookie = await cookieFor(id);
    expect((await get(path, cookie)).status).toBe(200);
    await db.prepare(`UPDATE users SET role = 'user' WHERE id = ?`).bind(id).run();
    await expectNotFound(await get(path, cookie));
  });

  it.each(PATHS)('%s：クエリ、ヘッダ、本文で管理者だと申告しても 404', async (path) => {
    const cookie = await cookieFor(await addUser());
    await expectNotFound(await get(`${path}?role=admin&admin=1`, cookie, { 'x-role': 'admin', 'x-admin': 'true' }));
    const res = await app.request(
      path,
      { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ role: 'admin' }) },
      env,
    );
    await expectNotFound(res);
  });

  it.each(PATHS)('%s：管理者は 200 で、個人情報を含まず、no-store が付く', async (path) => {
    const cookie = await adminCookie();
    const userId = await addUser({ source: 'x' });
    await addChats(userId, 1);
    await addCheckout(userId);
    const res = await get(path, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    for (const secret of ['@example.com', 'secret-', 'ひみつの呼び名', userId]) expect(body).not.toContain(secret);
  });

  it.each(['POST', 'PUT', 'DELETE'])('%s は、管理者でも 404', async (method) => {
    const cookie = await adminCookie();
    for (const path of PATHS) {
      const res = await app.request(
        path,
        { method, headers: { cookie, 'content-type': 'application/json' }, body: '{}' },
        env,
      );
      await expectNotFound(res);
    }
  });
});

describe('入力の検証', () => {
  it('days は 7・14・30 だけを受け、省略すると既定の日数', async () => {
    const cookie = await adminCookie();
    for (const days of adminConfig.dayOptions) {
      expect((await summaryOf(cookie, `?days=${days}`)).daily).toHaveLength(days);
    }
    expect((await summaryOf(cookie)).days).toBe(adminConfig.defaultDays);
    for (const bad of ['8', '', '07', '-7', 'abc']) {
      expect((await get(`/api/admin/summary?days=${bad}`, cookie)).status).toBe(400);
    }
  });

  it('負や数字でない offset は 400', async () => {
    const cookie = await adminCookie();
    for (const bad of ['-1', 'abc', '1.5', '']) {
      expect((await get(`/api/admin/users?offset=${bad}`, cookie)).status).toBe(400);
    }
  });
});

describe('集計', () => {
  it('データが1件もなくても 200 で、日別は日数分の 0 の行になる', async () => {
    const summary = await summaryOf(await adminCookie(), '?days=7');
    expect(summary.cohorts).toEqual([]);
    expect(summary.funnel).toEqual([]);
    expect(summary.refunds).toEqual([]);
    expect(summary.daily).toHaveLength(7);
    expect(summary.daily.every((d) => d.signups === 0 && d.chats === 0 && d.revenueYen === 0)).toBe(true);
    expect(summary.status).toMatchObject({
      pauseReason: null,
      costTodayMicroUsd: 0,
      balanceMismatches: 0,
      staleCheckouts: 0,
      unrecoveredCheckouts: 0,
    });
  });

  it('管理者とテスト用アカウントは、登録・会話・売上・一覧に入らない', async () => {
    const admin = await addUser({ role: 'admin' });
    const test = await addUser({ isTest: true });
    for (const id of [admin, test]) {
      await addChats(id, 6);
      await addCheckout(id);
    }
    const cookie = await cookieFor(admin);
    const summary = await summaryOf(cookie);
    expect(summary.cohorts).toEqual([]);
    expect(summary.daily[0]).toMatchObject({ signups: 0, chatUsers: 0, chats: 0, revenueYen: 0 });
    expect((await usersOf(cookie)).users).toEqual([]);
  });

  it('日本時間の 23:59 と 0:00 は別の日で、期間の最初の日の 0:00 の登録が入る', async () => {
    const now = jst('2026-12-30T12:00:00');
    // 7日の期間の最初の日は 12-24
    await addUser({ createdAt: jst('2026-12-24T00:00:00'), source: 'first' });
    await addUser({ createdAt: jst('2026-12-23T23:59:59.999'), source: 'before' });
    await addUser({ createdAt: jst('2026-12-29T23:59:00') });
    await addUser({ createdAt: jst('2026-12-30T00:00:00') });

    const summary = await loadSummary(db, 7, now);
    expect(summary.daily.map((d) => [d.day, d.signups])).toEqual([
      ['2026-12-30', 1],
      ['2026-12-29', 1],
      ['2026-12-28', 0],
      ['2026-12-27', 0],
      ['2026-12-26', 0],
      ['2026-12-25', 0],
      ['2026-12-24', 1],
    ]);
    const sources = summary.cohorts.map((c) => c.source);
    expect(sources).toContain('first');
    expect(sources).not.toContain('before');
  });

  it('会話した人、5往復以上、別の日の再訪を分けて数える', async () => {
    const now = jst('2026-12-30T12:00:00');
    const createdAt = jst('2026-12-28T12:00:00');
    await addUser({ createdAt, source: 'x' });
    await addChats(await addUser({ createdAt, source: 'x' }), 4, now);
    await addChats(await addUser({ createdAt, source: 'x' }), 5, now);
    // 0時をまたいだ2往復は、別の日の会話になる
    const revisit = await addUser({ createdAt, source: 'x' });
    await addChats(revisit, 1, jst('2026-12-29T23:59:00'));
    await addChats(revisit, 1, jst('2026-12-30T00:00:00'));
    // 返却した会話は数えない
    await addChats(await addUser({ createdAt, source: 'x' }), 5, now, 'refunded', 'error');

    const summary = await loadSummary(db, 7, now);
    expect(summary.cohorts).toEqual([
      { source: 'x', campaign: '', signups: 5, chatted: 3, chattedMany: 1, returned: 1, buyers: 0, revenueYen: 0 },
    ]);
    expect(summary.daily[0]).toMatchObject({ chatUsers: 3, chats: 10 });
  });

  it('購入が複数あっても、会話の数や人数は増えない', async () => {
    const cookie = await adminCookie();
    const id = await addUser({ source: 'x', campaign: 'pinned' });
    await addChats(id, 3);
    await addCheckout(id, { amount: 500 });
    await addCheckout(id, { amount: 1000 });
    await addCheckout(id, { amount: 9999, status: 'expired' });

    const summary = await summaryOf(cookie);
    expect(summary.cohorts).toEqual([
      { source: 'x', campaign: 'pinned', signups: 1, chatted: 1, chattedMany: 0, returned: 0, buyers: 1, revenueYen: 1500 },
    ]);
    expect(summary.daily[0]).toMatchObject({ signups: 1, chatUsers: 1, chats: 3, revenueYen: 1500 });
    expect((await usersOf(cookie)).users).toMatchObject([
      { id: id.slice(0, 8), chats: 3, chatDays: 1, paidYen: 1500, suspended: false, purchaseBlocked: false },
    ]);
  });

  it('流入元ごとの件数と、返却した会話を返す', async () => {
    const cookie = await adminCookie();
    const summary0 = await summaryOf(cookie);
    const today = summary0.daily[0]?.day;
    await db
      .prepare(`INSERT INTO funnel_daily (day, source, step, count) VALUES (?1, 'x', 'lp_view', 3), (?1, 'x', 'link_opened', 1)`)
      .bind(today)
      .run();
    const id = await addUser();
    await addChats(id, 2, Date.now(), 'refunded', 'refusal');
    await addChats(id, 1, Date.now() - 2 * DAY_MS, 'refunded', 'error');

    const summary = await summaryOf(cookie);
    expect(summary.funnel).toEqual([
      { source: 'x', lpView: 3, demoStart: 0, demoFinish: 0, loginView: 0, linkRequested: 0, linkOpened: 1 },
    ]);
    expect(summary.daily[0]?.lpView).toBe(3);
    expect(summary.refunds).toEqual([{ reason: 'refusal', count: 2 }]);
  });

  it('停止、残高の不一致、閉じていない決済、取り戻せなかったクレジットを知らせる', async () => {
    const cookie = await adminCookie();
    const id = await addUser();
    await db.batch([
      db.prepare(`INSERT INTO system_flags (key, value) VALUES ('chat_paused', '1')`),
      // 台帳とロットのない残高
      db.prepare(`INSERT INTO credit_balances (user_id, balance) VALUES (?, 5)`).bind(id),
    ]);
    await addCheckout(id, { status: 'open', at: Date.now() - adminConfig.staleCheckoutMs - 60_000 });
    await addCheckout(id, { status: 'open' });
    await addCheckout(id, { unrecovered: 2 });

    expect((await summaryOf(cookie)).status).toMatchObject({
      pauseReason: 'manual',
      balanceMismatches: 1,
      staleCheckouts: 1,
      unrecoveredCheckouts: 1,
    });
  });

  it('利用者の一覧は新しい順に1ページ分ずつ返し、続きの有無を知らせる', async () => {
    const cookie = await adminCookie();
    const size = adminConfig.usersPageSize;
    for (let i = 0; i <= size; i++) await addUser({ createdAt: Date.now() - i * 1000, source: `s${i}` });

    const first = await usersOf(cookie);
    expect(first.users).toHaveLength(size);
    expect(first.users[0]?.source).toBe('s0');
    expect(first.hasMore).toBe(true);
    const second = await usersOf(cookie, `?offset=${size}`);
    expect(second.users.map((u) => u.source)).toEqual([`s${size}`]);
    expect(second.hasMore).toBe(false);
  });
});
