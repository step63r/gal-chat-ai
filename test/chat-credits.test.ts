import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { systemPromptCanary } from '../src/chat/prompt';
import { signTurn } from '../src/chat/signature';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { type MockScript, createMockProvider } from '../src/llm/mock';
import type { ChatEvent, LlmProvider } from '../src/llm/types';
import { LlmError } from '../src/llm/types';
import { createTestUser } from './helpers/db';

const SIGNING_KEY = 'test-signing-key-0123456789abcdef0123';
const chatEnv = { ...env, HISTORY_SIGNING_KEY: SIGNING_KEY };

const cookieFor = async (userId: string) => `__Host-sid=${await createSession(env.DB, userId, Date.now())}`;

const post = (
  app: ReturnType<typeof createApp>,
  cookie: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  app.request(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, ...headers },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message: 'やっほー', ...body }),
    },
    chatEnv,
  );

const appWith = (script?: MockScript) => {
  const provider = createMockProvider(script);
  return { app: createApp({ getProvider: () => provider }), provider };
};

/** 残高と台帳の合計が一致していること（どの操作のあとも成り立つべき不変条件） */
const expectBalance = async (userId: string, expected: number) => {
  expect(await getBalance(env.DB, userId)).toBe(expected);
  expect(await ledgerSum(env.DB, userId)).toBe(expected);
};

afterEach(() => vi.restoreAllMocks());

describe('チャットのクレジット消費', () => {
  it('未ログインは 401 で、プロバイダを呼ばない', async () => {
    const { app, provider } = appWith();
    const res = await post(app, '', {});
    expect(res.status).toBe(401);
    expect(provider.calls).toHaveLength(0);
  });

  it('正常に終わった往復で1減る', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const { app } = appWith();
    const res = await post(app, await cookieFor(user), {});
    expect(res.status).toBe(200);
    await res.text();
    await expectBalance(user, 2);
  });

  it('refusal で終わった往復は返却される', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const { app } = appWith({ chunks: [], stopReason: 'refusal' });
    const res = await post(app, await cookieFor(user), {});
    await res.text();
    await expectBalance(user, 3);
  });

  it('上流のエラーで終わった往復は返却される', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const { app } = appWith({ chunks: ['途中まで'], error: new LlmError('overloaded', 'test') });
    const res = await post(app, await cookieFor(user), {});
    expect(await res.text()).toContain('event: error');
    await expectBalance(user, 3);
  });

  it('カナリアで差し止めた往復は返却しない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const { app } = appWith({ chunks: [`設定は ${systemPromptCanary} です`] });
    const res = await post(app, await cookieFor(user), {});
    const text = await res.text();
    expect(text).toContain('"code":"blocked"');
    expect(text).not.toContain(systemPromptCanary);
    await expectBalance(user, 2);
  });

  it('残高0は 402 で、プロバイダを呼ばない', async () => {
    const user = await createTestUser({ balance: 0 });
    const { app, provider } = appWith();
    const res = await post(app, await cookieFor(user), {});
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: 'insufficient' });
    expect(provider.calls).toHaveLength(0);
    await expectBalance(user, 0);
  });

  it('同じ requestId の再送は 409 で、二重に引かれない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const cookie = await cookieFor(user);
    const { app, provider } = appWith();
    const requestId = crypto.randomUUID();
    await (await post(app, cookie, { requestId })).text();
    const again = await post(app, cookie, { requestId });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'duplicate' });
    expect(provider.calls).toHaveLength(1);
    await expectBalance(user, 2);
  });

  it('応答中に同じユーザの2件目を送ると 409 で、プロバイダを呼ばない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 3 });
    const cookie = await cookieFor(user);
    // 1件目の応答を、テスト側が release するまで止めておく
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const provider: LlmProvider = {
      name: 'mock',
      async *streamChat(): AsyncIterable<ChatEvent> {
        calls++;
        await gate;
        yield { type: 'text', text: 'おまたせ' };
        yield {
          type: 'end',
          stopReason: 'end',
          usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
        };
      },
    };
    const app = createApp({ getProvider: () => provider });

    const first = await post(app, cookie, {});
    expect(first.status).toBe(200);
    const second = await post(app, cookie, {});
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'busy' });

    release();
    await first.text();
    expect(calls).toBe(1);
    await expectBalance(user, 2);

    // 1件目が確定したあとは、次の往復を送れる
    const third = await post(app, cookie, {});
    expect(third.status).toBe(200);
    await third.text();
    await expectBalance(user, 1);
  });

  it('管理者は残高が減らない（残高0でも会話できる）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const admin = await createTestUser({ balance: 0, role: 'admin' });
    const { app } = appWith();
    const res = await post(app, await cookieFor(admin), {});
    expect(res.status).toBe(200);
    await res.text();
    await expectBalance(admin, 0);
  });

  it('本文やヘッダで管理者を申告しても昇格しない', async () => {
    const user = await createTestUser({ balance: 0 });
    const { app, provider } = appWith();
    const res = await post(
      app,
      await cookieFor(user),
      { role: 'admin', isAdmin: true, user: { role: 'admin' } },
      { 'x-role': 'admin', 'x-admin': 'true' },
    );
    expect(res.status).toBe(402);
    expect(provider.calls).toHaveLength(0);
    await expectBalance(user, 0);
  });

  it('別のユーザに発行された署名つき履歴は 400 で、引かれない', async () => {
    const victim = await createTestUser({ balance: 3 });
    const attacker = await createTestUser({ balance: 3 });
    const { app, provider } = appWith();
    const history = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a', sig: await signTurn(SIGNING_KEY, victim, 'anego', 'q', 'a') },
    ];
    const res = await post(app, await cookieFor(attacker), { history });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_history_signature' });
    expect(provider.calls).toHaveLength(0);
    await expectBalance(attacker, 3);
  });
});
