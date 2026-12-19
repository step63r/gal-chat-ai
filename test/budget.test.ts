import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { chatPauseReason, estimateCostMicroUsd, recordUsage, utcDay } from '../src/budget/usage';
import { budgetConfig } from '../src/config/budget';
import { llmPricing } from '../src/config/llm';
import { getBalance } from '../src/credits/ledger';
import { createMockProvider } from '../src/llm/mock';
import type { ChatEvent, LlmProvider, Usage } from '../src/llm/types';
import { LlmError } from '../src/llm/types';
import { createTestUser } from './helpers/db';

const db = env.DB;
const chatEnv = { ...env, HISTORY_SIGNING_KEY: 'test-signing-key-0123456789abcdef0123' };

// daily_usage と system_flags はアプリ全体で1つなので、テストごとに片付ける
afterEach(async () => {
  await db.batch([db.prepare(`DELETE FROM daily_usage`), db.prepare(`DELETE FROM system_flags`)]);
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const todayCost = async () =>
  (await db.prepare(`SELECT cost_micro_usd, chats FROM daily_usage WHERE day = ?`).bind(utcDay(Date.now())).first<{
    cost_micro_usd: number;
    chats: number;
  }>()) ?? { cost_micro_usd: 0, chats: 0 };

const providerWith = (events: { usage?: Usage; error?: Error }): LlmProvider & { calls: number } => {
  const p = {
    name: 'mock',
    calls: 0,
    async *streamChat(): AsyncIterable<ChatEvent> {
      p.calls++;
      yield { type: 'text', text: 'やほ' };
      if (events.error) throw events.error;
      yield { type: 'end', stopReason: 'end', usage: events.usage! };
    },
  };
  return p;
};

const sendChat = async (provider: LlmProvider, role: 'user' | 'admin' = 'user') => {
  const user = await createTestUser({ balance: 5, role });
  const cookie = `__Host-sid=${await createSession(db, user, Date.now())}`;
  const app = createApp({ getProvider: () => provider });
  const res = await app.request(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message: 'やっほー' }),
    },
    chatEnv,
  );
  await res.text();
  return { res, user };
};

describe('estimateCostMicroUsd', () => {
  it('4種類のトークンにそれぞれの単価をかけて足し、切り上げる', () => {
    const usage = { inputTokens: 1000, cacheCreationInputTokens: 2000, cacheReadInputTokens: 10000, outputTokens: 300 };
    // 1000×0.1 + 2000×0.125 + 10000×0.01 + 300×0.5 = 100 + 250 + 100 + 150 = 600
    expect(estimateCostMicroUsd(usage)).toBe(600);
    expect(estimateCostMicroUsd({ inputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, outputTokens: 0 })).toBe(1);
  });

  it('使用量が分からなければ、1往復の最大の費用で数える', () => {
    expect(estimateCostMicroUsd(undefined)).toBe(llmPricing.maxCostPerChatMicroUsd);
  });
});

describe('chatPauseReason / recordUsage', () => {
  it('予算に達するまでは止めず、達したら budget。初めて達した1回だけ true を返す', async () => {
    const now = Date.now();
    const budget = budgetConfig.dailyBudgetMicroUsd;
    expect(await chatPauseReason(db, now)).toBeNull();
    expect(await recordUsage(db, now, budget - 1)).toBe(false);
    expect(await chatPauseReason(db, now)).toBeNull();
    expect(await recordUsage(db, now, 1)).toBe(true);
    expect(await chatPauseReason(db, now)).toBe('budget');
    expect(await recordUsage(db, now, 1)).toBe(false);
  });

  it('前日（UTC）の費用は数えない', async () => {
    const now = Date.now();
    await recordUsage(db, now - 24 * 60 * 60_000, budgetConfig.dailyBudgetMicroUsd);
    expect(await chatPauseReason(db, now)).toBeNull();
  });

  it('手動の停止スイッチで止まり、外せば戻る', async () => {
    await db.prepare(`INSERT INTO system_flags (key, value) VALUES ('chat_paused', '1')`).run();
    expect(await chatPauseReason(db, Date.now())).toBe('manual');
    await db.prepare(`UPDATE system_flags SET value = '0' WHERE key = 'chat_paused'`).run();
    expect(await chatPauseReason(db, Date.now())).toBeNull();
  });
});

describe('POST /api/chat と日次予算', () => {
  const usage = { inputTokens: 1000, cacheCreationInputTokens: 2000, cacheReadInputTokens: 10000, outputTokens: 300 };

  it('往復のあとに、使用量から計算した費用を積む', async () => {
    const { res } = await sendChat(providerWith({ usage }));
    expect(res.status).toBe(200);
    expect(await todayCost()).toEqual({ cost_micro_usd: 600, chats: 1 });
  });

  it('上流のエラーで使用量が分からない往復は、最大の費用で積む（クレジットは返却する）', async () => {
    const { user } = await sendChat(providerWith({ error: new LlmError('overloaded', 'test') }));
    expect(await todayCost()).toEqual({ cost_micro_usd: llmPricing.maxCostPerChatMicroUsd, chats: 1 });
    expect(await getBalance(db, user)).toBe(5);
  });

  it('予算に達していれば 503 で、予約もプロバイダの呼び出しもしない', async () => {
    await recordUsage(db, Date.now(), budgetConfig.dailyBudgetMicroUsd);
    const provider = createMockProvider();
    const { res, user } = await sendChat(provider);
    expect(res.status).toBe(503);
    expect(provider.calls).toHaveLength(0);
    expect(await getBalance(db, user)).toBe(5);
    const rows = await db.prepare(`SELECT COUNT(*) AS n FROM chat_requests WHERE user_id = ?`).bind(user).first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it('管理者も予算で止まる', async () => {
    await recordUsage(db, Date.now(), budgetConfig.dailyBudgetMicroUsd);
    const provider = createMockProvider();
    const { res } = await sendChat(provider, 'admin');
    expect(res.status).toBe(503);
    expect(provider.calls).toHaveLength(0);
  });

  it('手動の停止スイッチで止まる', async () => {
    await db.prepare(`INSERT INTO system_flags (key, value) VALUES ('chat_paused', '1')`).run();
    const provider = createMockProvider();
    expect((await sendChat(provider)).res.status).toBe(503);
    expect(provider.calls).toHaveLength(0);
  });
});
