import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { createMockProvider } from '../src/llm/mock';
import { budgetConfig } from '../src/config/budget';
import { getBalance, ledgerSum, reserveChat } from '../src/credits/ledger';
import { createTestUser } from './helpers/db';

const db = env.DB;
const { perMinute, perDay } = budgetConfig.chatLimit;

/** 指定した時刻に作られた、確定済みの往復を n 件入れる（上限の判定は created_at で数える） */
const insertPastChats = async (userId: string, n: number, createdAt: number) => {
  const stmts = Array.from({ length: n }, () =>
    db
      .prepare(
        `INSERT INTO chat_requests (id, user_id, status, charged, lease_expires_at, created_at)
         VALUES (?, ?, 'completed', 0, ?, ?)`,
      )
      .bind(crypto.randomUUID(), userId, createdAt, createdAt),
  );
  if (stmts.length) await db.batch(stmts);
};

const reserve = (userId: string, now: number, isAdmin = false) =>
  reserveChat(db, { requestId: crypto.randomUUID(), userId, isAdmin, now });

const expectBalance = async (userId: string, expected: number) => {
  expect(await getBalance(db, userId)).toBe(expected);
  expect(await ledgerSum(db, userId)).toBe(expected);
};

describe('ユーザごとの会話の上限', () => {
  it(`直近1分に${perMinute}往復していれば rate_limited で、クレジットは減らない`, async () => {
    const user = await createTestUser({ balance: 5 });
    const now = Date.now();
    await insertPastChats(user, perMinute, now - 30_000);
    expect(await reserve(user, now)).toEqual({ ok: false, reason: 'rate_limited' });
    await expectBalance(user, 5);
  });

  it('1分より前の往復は、1分の上限には数えない', async () => {
    const user = await createTestUser({ balance: 5 });
    const now = Date.now();
    await insertPastChats(user, perMinute, now - 61_000);
    expect(await reserve(user, now)).toEqual({ ok: true, charged: 1 });
    await expectBalance(user, 4);
  });

  it(`直近24時間に${perDay}往復していれば daily_limit で、クレジットは減らない`, async () => {
    const user = await createTestUser({ balance: 5 });
    const now = Date.now();
    await insertPastChats(user, perDay, now - 60 * 60_000);
    expect(await reserve(user, now)).toEqual({ ok: false, reason: 'daily_limit' });
    await expectBalance(user, 5);
  });

  it(`直近24時間が${perDay - 1}往復なら、まだ送れる`, async () => {
    const user = await createTestUser({ balance: 5 });
    const now = Date.now();
    await insertPastChats(user, perDay - 1, now - 60 * 60_000);
    expect((await reserve(user, now)).ok).toBe(true);
  });

  it('24時間より前の往復は数えない', async () => {
    const user = await createTestUser({ balance: 5 });
    const now = Date.now();
    await insertPastChats(user, perDay, now - 25 * 60 * 60_000);
    expect((await reserve(user, now)).ok).toBe(true);
  });

  it('管理者は上限の対象外', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const now = Date.now();
    await insertPastChats(admin, perDay, now - 30_000);
    expect(await reserve(admin, now, true)).toEqual({ ok: true, charged: 0 });
  });
});

describe('POST /api/chat の上限', () => {
  it.each([
    ['1分', perMinute, 30_000, 'rate_limited'],
    ['24時間', perDay, 60 * 60_000, 'daily_limit'],
  ])('%sの上限に達していれば 429 で、プロバイダを呼ばない', async (_, n, ago, error) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 5 });
    await insertPastChats(user, n, Date.now() - ago);
    const provider = createMockProvider();
    const app = createApp({ getProvider: () => provider });
    const res = await app.request(
      '/api/chat',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `__Host-sid=${await createSession(db, user, Date.now())}` },
        body: JSON.stringify({ requestId: crypto.randomUUID(), message: 'やっほー' }),
      },
      { ...env, HISTORY_SIGNING_KEY: 'test-signing-key-0123456789abcdef0123' },
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error });
    expect(provider.calls).toHaveLength(0);
    await expectBalance(user, 5);
    vi.restoreAllMocks();
  });
});
