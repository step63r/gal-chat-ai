import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { creditConfig } from '../src/config/credits';
import { completeChat, getBalance, ledgerSum, refundChat, reserveChat } from '../src/credits/ledger';
import { createTestUser } from './helpers/db';

const db = () => env.DB;
const rid = () => crypto.randomUUID();

const expectConsistent = async (userId: string) => {
  expect(await ledgerSum(db(), userId)).toBe(await getBalance(db(), userId));
};

const requestRow = (id: string) =>
  db().prepare(`SELECT status, charged, stop_reason FROM chat_requests WHERE id = ?`).bind(id).first<{
    status: string;
    charged: number;
    stop_reason: string | null;
  }>();

describe('reserveChat', () => {
  it('予約で1クレジット減り、台帳と残高が一致する', async () => {
    const userId = await createTestUser({ balance: 3 });
    const r = await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now: Date.now() });
    expect(r).toEqual({ ok: true, charged: 1 });
    expect(await getBalance(db(), userId)).toBe(2);
    await expectConsistent(userId);
  });

  it('残高0なら insufficient で、何も書かれない', async () => {
    const userId = await createTestUser({ balance: 0 });
    const requestId = rid();
    const r = await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
    expect(r).toEqual({ ok: false, reason: 'insufficient' });
    expect(await getBalance(db(), userId)).toBe(0);
    expect(await requestRow(requestId)).toBeNull();
    await expectConsistent(userId);
  });

  it('残高1のユーザが同時に5件予約しても、成功は1件だけで残高はマイナスにならない', async () => {
    const userId = await createTestUser({ balance: 1 });
    const now = Date.now();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await getBalance(db(), userId)).toBe(0);
    await expectConsistent(userId);
  });

  it('残高が十分でも、同時に予約できるのは1件だけ（残りは busy）', async () => {
    const userId = await createTestUser({ balance: 10 });
    const now = Date.now();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'busy')).toHaveLength(4);
    expect(await getBalance(db(), userId)).toBe(9);
    await expectConsistent(userId);
  });

  it('同じ冪等キーの2回目は duplicate で、残高は変わらない（確定後でも同じ）', async () => {
    const userId = await createTestUser({ balance: 5 });
    const requestId = rid();
    const now = Date.now();
    expect((await reserveChat(db(), { requestId, userId, isAdmin: false, now })).ok).toBe(true);
    await completeChat(db(), { requestId, now });
    const again = await reserveChat(db(), { requestId, userId, isAdmin: false, now });
    expect(again).toEqual({ ok: false, reason: 'duplicate' });
    expect(await getBalance(db(), userId)).toBe(4);
    await expectConsistent(userId);
  });

  it('予約中は busy、確定したあとは次の予約ができる', async () => {
    const userId = await createTestUser({ balance: 5 });
    const first = rid();
    const now = Date.now();
    await reserveChat(db(), { requestId: first, userId, isAdmin: false, now });
    expect(await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now })).toEqual({
      ok: false,
      reason: 'busy',
    });
    await completeChat(db(), { requestId: first, now });
    expect((await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now })).ok).toBe(true);
    expect(await getBalance(db(), userId)).toBe(3);
  });

  it('別のユーザの予約中は、こちらの予約を妨げない', async () => {
    const a = await createTestUser({ balance: 1 });
    const b = await createTestUser({ balance: 1 });
    const now = Date.now();
    expect((await reserveChat(db(), { requestId: rid(), userId: a, isAdmin: false, now })).ok).toBe(true);
    expect((await reserveChat(db(), { requestId: rid(), userId: b, isAdmin: false, now })).ok).toBe(true);
  });

  it('残高の行がないユーザは insufficient で、台帳にも何も書かれない', async () => {
    const userId = crypto.randomUUID();
    await db().prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).bind(userId, `${userId}@example.com`, 0).run();
    const r = await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now: Date.now() });
    expect(r).toEqual({ ok: false, reason: 'insufficient' });
    expect(await ledgerSum(db(), userId)).toBe(0);
  });
});

describe('管理者', () => {
  it('残高0でも予約でき、残高も台帳も変わらない', async () => {
    const userId = await createTestUser({ balance: 0, role: 'admin' });
    const requestId = rid();
    const r = await reserveChat(db(), { requestId, userId, isAdmin: true, now: Date.now() });
    expect(r).toEqual({ ok: true, charged: 0 });
    expect(await getBalance(db(), userId)).toBe(0);
    expect(await ledgerSum(db(), userId)).toBe(0);
    expect((await requestRow(requestId))?.charged).toBe(0);
  });

  it('同時実行1つまでの制限は受ける', async () => {
    const userId = await createTestUser({ balance: 0, role: 'admin' });
    const now = Date.now();
    await reserveChat(db(), { requestId: rid(), userId, isAdmin: true, now });
    expect(await reserveChat(db(), { requestId: rid(), userId, isAdmin: true, now })).toEqual({
      ok: false,
      reason: 'busy',
    });
  });

  it('返却しても残高と台帳は変わらない', async () => {
    const userId = await createTestUser({ balance: 0, role: 'admin' });
    const requestId = rid();
    await reserveChat(db(), { requestId, userId, isAdmin: true, now: Date.now() });
    expect(await refundChat(db(), { requestId, now: Date.now() })).toBe(true);
    expect(await getBalance(db(), userId)).toBe(0);
    expect(await ledgerSum(db(), userId)).toBe(0);
  });
});

describe('completeChat / refundChat', () => {
  it('確定すると completed になり、残高は予約時のまま', async () => {
    const userId = await createTestUser({ balance: 2 });
    const requestId = rid();
    await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
    expect(
      await completeChat(db(), { requestId, stopReason: 'end', inputTokens: 10, outputTokens: 20, now: Date.now() }),
    ).toBe(true);
    expect((await requestRow(requestId))?.status).toBe('completed');
    expect(await getBalance(db(), userId)).toBe(1);
    await expectConsistent(userId);
  });

  it('返却すると refunded になり、残高が戻る', async () => {
    const userId = await createTestUser({ balance: 2 });
    const requestId = rid();
    await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
    expect(await refundChat(db(), { requestId, stopReason: 'refusal', now: Date.now() })).toBe(true);
    expect(await requestRow(requestId)).toMatchObject({ status: 'refunded', stop_reason: 'refusal' });
    expect(await getBalance(db(), userId)).toBe(2);
    await expectConsistent(userId);
  });

  it('返却を2回走らせても、戻るのは1回だけ', async () => {
    const userId = await createTestUser({ balance: 2 });
    const requestId = rid();
    await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
    const results = await Promise.all([
      refundChat(db(), { requestId, now: Date.now() }),
      refundChat(db(), { requestId, now: Date.now() }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await getBalance(db(), userId)).toBe(2);
    await expectConsistent(userId);
  });

  it('確定済みのリクエストを返却しても、残高は戻らない', async () => {
    const userId = await createTestUser({ balance: 2 });
    const requestId = rid();
    await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
    await completeChat(db(), { requestId, now: Date.now() });
    expect(await refundChat(db(), { requestId, now: Date.now() })).toBe(false);
    expect((await requestRow(requestId))?.status).toBe('completed');
    expect(await getBalance(db(), userId)).toBe(1);
    await expectConsistent(userId);
  });

  it('確定と返却が同時に走っても、どちらか一方だけが効く', async () => {
    for (let i = 0; i < 5; i++) {
      const userId = await createTestUser({ balance: 1 });
      const requestId = rid();
      await reserveChat(db(), { requestId, userId, isAdmin: false, now: Date.now() });
      const [completed, refunded] = await Promise.all([
        completeChat(db(), { requestId, now: Date.now() }),
        refundChat(db(), { requestId, now: Date.now() }),
      ]);
      expect(Number(completed) + Number(refunded)).toBe(1);
      const status = (await requestRow(requestId))?.status;
      expect(await getBalance(db(), userId)).toBe(status === 'refunded' ? 1 : 0);
      await expectConsistent(userId);
    }
  });
});

describe('リースの回収', () => {
  it('期限切れの予約は、次の予約の前に返却され、次の予約ができる', async () => {
    const userId = await createTestUser({ balance: 1 });
    const stale = rid();
    const t0 = Date.now();
    await reserveChat(db(), { requestId: stale, userId, isAdmin: false, now: t0 });
    expect(await getBalance(db(), userId)).toBe(0);

    const later = t0 + creditConfig.leaseMs + 1;
    const r = await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now: later });
    expect(r.ok).toBe(true);
    expect(await requestRow(stale)).toMatchObject({ status: 'refunded', stop_reason: 'lease_expired' });
    expect(await getBalance(db(), userId)).toBe(0);
    await expectConsistent(userId);
  });

  it('期限内の予約は回収しない', async () => {
    const userId = await createTestUser({ balance: 2 });
    const t0 = Date.now();
    await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now: t0 });
    const r = await reserveChat(db(), { requestId: rid(), userId, isAdmin: false, now: t0 + creditConfig.leaseMs - 1 });
    expect(r).toEqual({ ok: false, reason: 'busy' });
  });
});
