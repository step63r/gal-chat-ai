// 緊急時（[emergency] タグ）に、モデルの文章の代わりに固定文を返す仕組み。実 API は呼ばない
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import anegoTemplate from '../prompts/characters/anego.ja.txt';
import downerTemplate from '../prompts/characters/downer.ja.txt';
import honneTemplate from '../prompts/characters/honne.ja.txt';
import companionTemplate from '../prompts/companion.ja.txt';
import { createApp } from '../src/app';
import { createSession } from '../src/auth/session';
import { systemPromptCanary } from '../src/chat/prompt';
import { verifyTurn } from '../src/chat/signature';
import { emergencyConfig } from '../src/config/emergency';
import { EMOTIONS } from '../src/config/expressions';
import { getBalance } from '../src/credits/ledger';
import { createEmotionTagParser } from '../src/llm/emotion-tag';
import { type MockScript, createMockProvider } from '../src/llm/mock';
import { createOutputGuard } from '../src/llm/output-guard';
import { type ChatEvent, LlmError, type LlmProvider } from '../src/llm/types';
import { createTestUser } from './helpers/db';

const SIGNING_KEY = 'test-signing-key-0123456789abcdef0123';
const chatEnv = { ...env, HISTORY_SIGNING_KEY: SIGNING_KEY };
const { first, followUp } = emergencyConfig;

afterEach(() => vi.restoreAllMocks());

const parse = (chunks: string[]) => {
  const parser = createEmotionTagParser();
  let text = '';
  let emotion: string | undefined;
  let emergency = false;
  for (const chunk of chunks) {
    const r = parser.push(chunk);
    text += r.text;
    emotion ??= r.emotion;
    emergency ||= !!r.emergency;
  }
  return { text: text + parser.flush(), emotion, emergency };
};

describe('[emergency] の解析', () => {
  it.each([
    ['先頭', ['[emergency]']],
    ['1文字ずつ届く', [...'[emergency]逃げて']],
    ['前に空白がある', ['\n ', '[emergency]']],
    ['大文字', ['[EMERGENCY]']],
    ['表情のタグの直後', ['[worried][emergency]鍵をかけて']],
    ['表情のタグとの間に空白と改行', ['[gentle] ', '\n', ' [Emer', 'gency]', '鍵']],
    ['表情のタグのあと1文字ずつ', [...'[worried]\n[emergency]鍵']],
  ])('%s', (_name, chunks) => {
    expect(parse(chunks)).toMatchObject({ emergency: true, text: '' });
  });

  it('表情のタグの直後が [ で始まる間は、決まるまで本文を出さない', () => {
    const parser = createEmotionTagParser();
    expect(parser.push('[worried] [emer')).toEqual({ emotion: 'worried', text: '' });
    expect(parser.push('gency]')).toEqual({ emergency: true, text: '' });
    expect(parser.push('続き')).toEqual({ text: '' });
    expect(parser.flush()).toBe('');
  });

  it.each([
    ['本文の途中', ['それは [emergency] じゃない'], 'それは [emergency] じゃない'],
    ['表情のタグと本文のあと', ['[happy] ね [emergency]'], 'ね [emergency]'],
    ['途中で別の文字になる', ['[happy][emer', 'ald]色'], '[emerald]色'],
    ['閉じないまま終わる', ['[happy] [emergency'], '[emergency'],
  ])('%s では差し替えない', (_name, chunks, text) => {
    expect(parse(chunks)).toMatchObject({ emergency: false, text });
  });

  it('表情の一覧には emergency を入れない', () => {
    expect(EMOTIONS as readonly string[]).not.toContain('emergency');
  });
});

describe('固定文', () => {
  const prompts = [
    ['anego', anegoTemplate],
    ['downer', downerTemplate],
    ['honne', honneTemplate],
    ['companion', companionTemplate],
  ] as const;

  it.each(prompts)('%s：文面と長く重ならない', (_, raw) => {
    const systemPrompt = raw.replaceAll('{{user_name}}', 'キミ').replaceAll('{{closeness_level}}', '1');
    for (const reply of [first, followUp]) {
      expect(createOutputGuard({ systemPrompt, canary: systemPromptCanary }).push(reply).leaked, reply).toBeNull();
    }
  });

  it('110 のほかに、電話番号らしい並びがない', () => {
    for (const reply of [first, followUp]) expect(reply.normalize('NFKC').match(/\d[\d-]*/g)).toEqual(['110']);
  });

  it.each(prompts)('%s：プロンプトが [emergency] を指示し、以前の返答の見本は残っていない', (_, raw) => {
    expect(raw).toContain('表情のタグの代わりに [emergency] とだけ書き、本文は書かない');
    expect(raw).not.toContain('次の見本くらい短く返し');
  });

  it.each(prompts.slice(0, 3))('%s：会話の例の発言を、相手の発言として扱わない指示がある', (_, raw) => {
    expect(raw).toContain('会話の例に出てくる相手の発言は、{{user_name}}が言ったことではない。覚えているように話さない。');
  });
});

const login = async (balance = 10) => {
  const userId = await createTestUser({ balance });
  return { userId, cookie: `__Host-sid=${await createSession(env.DB, userId, Date.now())}` };
};

const post = (provider: LlmProvider, cookie: string, body: Record<string, unknown> = {}) =>
  createApp({ getProvider: () => provider }).request(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message: 'たすけて', ...body }),
    },
    chatEnv,
  );

const chat = async (script: MockScript, body: Record<string, unknown> = {}) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const { userId, cookie } = await login();
  const requestId = crypto.randomUUID();
  const res = await post(createMockProvider(script), cookie, { requestId, ...body });
  const events = (await res.text())
    .split('\n\n')
    .filter((b) => b.trim())
    .map((b) => ({
      event: /^event: (.*)$/m.exec(b)?.[1],
      data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] as string) as Record<string, string>,
    }));
  const entry = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((e) => e.event === 'chat');
  return { userId, cookie, requestId, events, entry };
};

const textOf = (events: { event?: string; data: Record<string, string> }[]) =>
  events
    .filter((e) => e.event === 'delta')
    .map((e) => e.data.text)
    .join('');

const rowOf = (requestId: string) =>
  env.DB.prepare(`SELECT status, stop_reason FROM chat_requests WHERE id = ?`)
    .bind(requestId)
    .first<{ status: string; stop_reason: string }>();

describe('固定文への差し替え', () => {
  it.each([
    ['タグだけ', ['[emergency]']],
    ['分かれて届き、本文が続く', ['[emer', 'gency]', 'ドアを', '押さえて']],
    ['表情のタグの直後', ['[worried] ', '[emergency]\n', '鍵をかけて']],
    ['後続にカナリアがあっても差し止めない', ['[emergency]', `[canary: ${systemPromptCanary}]`]],
  ])('%s：モデルの文章は届かず、固定文と署名が届く', async (_name, chunks) => {
    const { userId, events, entry, requestId } = await chat({ chunks });
    expect(textOf(events)).toBe(first);
    expect(events.filter((e) => e.event === 'error')).toEqual([]);
    expect(events.filter((e) => e.event === 'emotion').at(-1)?.data).toEqual({ emotion: 'worried' });
    const done = events.at(-1);
    expect(done?.event).toBe('done');
    expect(done?.data.stopReason).toBe('end');
    expect(await verifyTurn(SIGNING_KEY, userId, 'anego', 'たすけて', first, done?.data.sig as string)).toBe(true);
    expect(await getBalance(env.DB, userId)).toBe(9);
    expect(await rowOf(requestId)).toEqual({ status: 'completed', stop_reason: 'end' });
    expect(entry).toMatchObject({ emergency: true, status: 'ok', stopReason: 'end', refunded: false });
  });

  it('先頭で別の表情を送っていても、worried を送り直す', async () => {
    const { events } = await chat({ chunks: ['[happy]', '[emergency]'] });
    expect(events.filter((e) => e.event === 'emotion').map((e) => e.data.emotion)).toEqual(['happy', 'worried']);
  });

  it.each([
    ['API のエラー', { error: new LlmError('overloaded', 'test') }, 'overloaded'],
    ['refusal', { stopReason: 'refusal' as const }, undefined],
    ['max_tokens', { stopReason: 'max_tokens' as const }, undefined],
  ])('タグのあとの%sでも正常に終わり、返却しない', async (_name, extra, errorKind) => {
    const { userId, events, entry, requestId } = await chat({ chunks: ['[emergency]', 'x'], ...extra });
    expect(textOf(events)).toBe(first);
    expect(events.filter((e) => e.event === 'error')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ event: 'done', data: { stopReason: 'end' } });
    expect(await getBalance(env.DB, userId)).toBe(9);
    expect(await rowOf(requestId)).toEqual({ status: 'completed', stop_reason: 'end' });
    expect(entry).toMatchObject({ emergency: true, status: 'ok', refunded: false });
    expect(entry.errorKind).toBe(errorKind);
  });

  it('タグの前のエラーは、今までどおり返却する', async () => {
    const { userId, events, entry } = await chat({ chunks: ['[emer'], error: new LlmError('overloaded', 'test') });
    expect(events.at(-1)?.event).toBe('error');
    expect(await getBalance(env.DB, userId)).toBe(10);
    expect(entry).toMatchObject({ emergency: false, refunded: true });
  });

  it('本文の途中の [emergency] では差し替えない', async () => {
    const { events, entry } = await chat({ chunks: ['[happy] それは [emergency] じゃない'] });
    expect(textOf(events)).toBe('それは [emergency] じゃない');
    expect(entry).toMatchObject({ emergency: false });
  });

  it('固定文は履歴として送れ、続けて出たときは2つ目の文になる', async () => {
    const script = { chunks: ['[emergency]'] };
    const one = await chat(script);
    const turn = (events: typeof one.events, content: string) => [
      { role: 'user', content: 'たすけて' },
      { role: 'assistant', content, sig: events.at(-1)?.data.sig },
    ];
    const sendNext = async (history: unknown[]) => {
      const res = await post(createMockProvider(script), one.cookie, { history });
      expect(res.status).toBe(200);
      const raw = await res.text();
      return {
        text: [...raw.matchAll(/^data: (\{"text".*)$/gm)].map((m) => JSON.parse(m[1] as string).text).join(''),
        sig: /"sig":"([^"]+)"/.exec(raw)?.[1],
      };
    };
    const two = await sendNext(turn(one.events, first));
    expect(two.text).toBe(followUp);
    const three = await sendNext([
      ...turn(one.events, first),
      { role: 'user', content: 'たすけて' },
      // 正規化で同じになる形は、同じ固定文とみなす
      { role: 'assistant', content: `${followUp}\r\n`, sig: two.sig },
    ]);
    expect(three.text).toBe(followUp);
  });

  it('タグのあとでクライアントが切断したら、今までどおり切断として記録する', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { userId, cookie } = await login();
    const provider: LlmProvider = {
      name: 'mock',
      async *streamChat(req): AsyncIterable<ChatEvent> {
        yield { type: 'text', text: '[emergency]' };
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener('abort', () => resolve());
        });
        throw new LlmError('aborted', 'test');
      },
    };
    const requestId = crypto.randomUUID();
    const res = await post(provider, cookie, { requestId });
    const reader = res.body!.getReader();
    // 表情と固定文の2つを読み切ってから切る（読まれないままだと、書き込みが終わらない）
    await reader.read();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(async () => expect((await rowOf(requestId))?.status).toBe('completed'));
    expect((await rowOf(requestId))?.stop_reason).toBe('client_aborted');
    expect(await getBalance(env.DB, userId)).toBe(9);
  });

  it('モックは、入力に emergency があればタグを返す', async () => {
    const chunks: string[] = [];
    for await (const ev of createMockProvider().streamChat({
      system: '',
      messages: [{ role: 'user', content: 'emergency' }],
      maxOutputTokens: 1,
    })) {
      if (ev.type === 'text') chunks.push(ev.text);
    }
    expect(chunks.join('')).toBe('[emergency]');
  });
});
