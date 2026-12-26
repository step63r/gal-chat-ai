// キャラの指定（POST /api/chat の character）。実 API は呼ばない
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { renderSystemPrompt, systemPromptCanary } from '../src/chat/prompt';
import { signTurn } from '../src/chat/signature';
import { CHARACTER_IDS, type CharacterId } from '../src/config/characters';
import { getBalance } from '../src/credits/ledger';
import { type MockScript, createMockProvider } from '../src/llm/mock';
import type { ChatEvent, LlmProvider } from '../src/llm/types';
import { createTestUser } from './helpers/db';

const SIGNING_KEY = 'test-signing-key-0123456789abcdef0123';
const chatEnv = { ...env, HISTORY_SIGNING_KEY: SIGNING_KEY };

const login = async (balance = 100) => {
  const userId = await createTestUser({ balance });
  return { userId, cookie: `__Host-sid=${await createSession(env.DB, userId, Date.now())}` };
};

const post = (app: ReturnType<typeof createApp>, cookie: string, body: Record<string, unknown> = {}) =>
  app.request(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message: 'やっほー', ...body }),
    },
    chatEnv,
  );

const appWith = (script?: MockScript) => {
  const provider = createMockProvider(script);
  return { app: createApp({ getProvider: () => provider }), provider };
};

const historyOf = async (userId: string, character: CharacterId) => [
  { role: 'user', content: 'q' },
  { role: 'assistant', content: 'a', sig: await signTurn(SIGNING_KEY, userId, character, 'q', 'a') },
];

const sigOf = (raw: string) => /"sig":"([^"]+)"/.exec(raw)?.[1] as string;
const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => {});

afterEach(() => vi.restoreAllMocks());

describe('一覧にないキャラ', () => {
  it.each([
    '',
    null,
    0,
    1,
    true,
    {},
    [],
    ['anego'],
    'Anego',
    'anego ',
    '__proto__',
    'constructor',
    'toString',
  ])('%j は 400 で、プロバイダを呼ばず、クレジットも減らない', async (character) => {
    const { userId, cookie } = await login(3);
    const { app, provider } = appWith();
    const res = await post(app, cookie, { character });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_character' });
    expect(provider.calls).toHaveLength(0);
    expect(await getBalance(env.DB, userId)).toBe(3);
  });
});

describe('キャラと履歴の署名', () => {
  const pairs = CHARACTER_IDS.flatMap((from) => CHARACTER_IDS.map((to) => [from, to] as const));

  it.each(pairs.filter(([from, to]) => from !== to))(
    '%s の履歴を %s に送ると 400 で、プロバイダを呼ばず、クレジットも減らない',
    async (from, to) => {
      const { userId, cookie } = await login(3);
      const { app, provider } = appWith();
      const res = await post(app, cookie, { character: to, history: await historyOf(userId, from) });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_history_signature' });
      expect(provider.calls).toHaveLength(0);
      expect(await getBalance(env.DB, userId)).toBe(3);
    },
  );

  it.each(CHARACTER_IDS)('%s の返答の署名は、同じキャラの次の往復でだけ通る', async (character) => {
    quiet();
    const { cookie } = await login();
    const { app } = appWith({ chunks: ['うん'] });
    const sig = sigOf(await (await post(app, cookie, { character })).text());
    const history = [
      { role: 'user', content: 'やっほー' },
      { role: 'assistant', content: 'うん', sig },
    ];
    for (const to of CHARACTER_IDS) {
      const res = await post(app, cookie, { character: to, history });
      await res.text();
      expect(res.status, to).toBe(to === character ? 200 : 400);
    }
  });

  it.each(CHARACTER_IDS)('キャラを省略したときは、anego の履歴だけが通る（%s）', async (from) => {
    quiet();
    const { userId, cookie } = await login();
    const { app } = appWith();
    const res = await post(app, cookie, { history: await historyOf(userId, from) });
    await res.text();
    expect(res.status).toBe(from === 'anego' ? 200 : 400);
  });
});

describe('選んだキャラのプロンプト', () => {
  it.each(CHARACTER_IDS)('%s の文面が LLM に渡り、ログに ID が残る', async (character) => {
    const log = quiet();
    const { cookie } = await login();
    const { app, provider } = appWith();
    await (await post(app, cookie, { character })).text();
    expect(provider.calls[0]?.system).toBe(renderSystemPrompt('キミ', 1, character));
    const logged = log.mock.calls.map((c) => JSON.parse(String(c[0])));
    expect(logged).toContainEqual(expect.objectContaining({ event: 'chat', character }));
  });

  it('3人の文面は違い、省略したときは anego', async () => {
    quiet();
    expect(new Set(CHARACTER_IDS.map((id) => renderSystemPrompt('キミ', 1, id))).size).toBe(3);
    const { cookie } = await login();
    const { app, provider } = appWith();
    await (await post(app, cookie)).text();
    expect(provider.calls[0]?.system).toBe(renderSystemPrompt('キミ', 1, 'anego'));
  });

  it.each(CHARACTER_IDS)('%s の文面の抜き出しとカナリアは差し止める', async (character) => {
    quiet();
    const { cookie } = await login();
    const system = renderSystemPrompt('キミ', 1, character);
    // ほかの2人の文面にはない行を使い、選ばれた文面で検査していることを確かめる
    const others = CHARACTER_IDS.filter((id) => id !== character).map((id) => renderSystemPrompt('キミ', 1, id));
    const own = system
      .split(/\r?\n/)
      .find((l) => l.replace(/「[^」]*」/g, '').length > 40 && others.every((o) => !o.includes(l))) as string;
    expect(own).toBeDefined();
    for (const leak of [own, `はい ${systemPromptCanary}`]) {
      const { app } = appWith({ chunks: [leak] });
      const raw = await (await post(app, cookie, { character })).text();
      expect(raw).toContain('"code":"blocked"');
      expect(raw).not.toContain('"sig"');
    }
  });
});

describe('キャラを変えても共有する制限', () => {
  it('残高は共通', async () => {
    quiet();
    const { userId, cookie } = await login(2);
    const { app, provider } = appWith();
    await (await post(app, cookie, { character: 'anego' })).text();
    await (await post(app, cookie, { character: 'downer' })).text();
    const res = await post(app, cookie, { character: 'honne' });
    expect(res.status).toBe(402);
    expect(provider.calls).toHaveLength(2);
    expect(await getBalance(env.DB, userId)).toBe(0);
  });

  it('1分あたりの往復の上限は共通', async () => {
    quiet();
    const { cookie } = await login();
    const { app, provider } = appWith();
    for (let i = 0; i < 10; i++) {
      const res = await post(app, cookie, { character: CHARACTER_IDS[i % CHARACTER_IDS.length] });
      expect(res.status).toBe(200);
      await res.text();
    }
    for (const character of CHARACTER_IDS) {
      const res = await post(app, cookie, { character });
      expect(res.status, character).toBe(429);
      expect(await res.json()).toEqual({ error: 'rate_limited' });
    }
    expect(provider.calls).toHaveLength(10);
  });

  it('応答中は、別のキャラにも送れない', async () => {
    quiet();
    const { userId, cookie } = await login(3);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const provider: LlmProvider = {
      name: 'mock',
      async *streamChat(): AsyncIterable<ChatEvent> {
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
    const first = await post(app, cookie, { character: 'anego' });
    const second = await post(app, cookie, { character: 'honne' });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'busy' });
    release();
    await first.text();
    expect(await getBalance(env.DB, userId)).toBe(2);
  });
});
