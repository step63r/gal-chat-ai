import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { type TurnstileInput, createTurnstileVerifier } from '../src/auth/turnstile';
import { providerFromEnv } from '../src/llm';
import { CONSENT, TURNSTILE_OK, postJson, randomTestIp, testEnv, uniqueEmail } from './helpers/auth';

afterEach(() => vi.restoreAllMocks());

const REAL_SECRET = '0x4AAAAAAAdummy-secret-for-test';
const PASS_SECRET = '1x0000000000000000000000000000000AA';

const input = (over: Partial<TurnstileInput> = {}): TurnstileInput => ({
  secret: REAL_SECRET,
  token: 'tok',
  expectedHostname: 'localhost',
  remoteIp: '203.0.113.5',
  ...over,
});

/** siteverify の応答を返すフェイクの fetch。送られた中身も記録する */
const fakeFetch = (body: unknown, status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
};

describe('createTurnstileVerifier（siteverify の応答の判定）', () => {
  it('本番の鍵：success・hostname・action がすべて合えば通す', async () => {
    const { fn } = fakeFetch({ success: true, hostname: 'localhost', action: 'login' });
    expect(await createTurnstileVerifier(fn)(input())).toBe(true);
  });

  it.each([
    ['success が false', { success: false, hostname: 'localhost', action: 'login', 'error-codes': ['invalid-input-response'] }],
    ['hostname が違う', { success: true, hostname: 'evil.example', action: 'login' }],
    ['hostname が example.com（テスト用の鍵でない）', { success: true, hostname: 'example.com', action: 'login' }],
    ['action が違う', { success: true, hostname: 'localhost', action: 'signup' }],
    ['action がない（テスト用の鍵でない）', { success: true, hostname: 'localhost' }],
    ['success が文字列', { success: 'true', hostname: 'localhost', action: 'login' }],
  ])('本番の鍵：%s なら通さない', async (_, body) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fn } = fakeFetch(body);
    expect(await createTurnstileVerifier(fn)(input())).toBe(false);
  });

  it('テスト用の鍵だけは、hostname が example.com で action がなくても通す', async () => {
    const { fn } = fakeFetch({ success: true, hostname: 'example.com' });
    expect(await createTurnstileVerifier(fn)(input({ secret: PASS_SECRET }))).toBe(true);
  });

  it('テスト用の鍵でも success が false なら通さない', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fn } = fakeFetch({ success: false, hostname: 'example.com', 'error-codes': ['timeout-or-duplicate'] });
    expect(await createTurnstileVerifier(fn)(input({ secret: '3x0000000000000000000000000000000AA' }))).toBe(false);
  });

  it.each([
    ['HTTP 500', () => fakeFetch({ success: true, hostname: 'localhost', action: 'login' }, 500).fn],
    ['JSON でない応答', () => fakeFetch('<html>').fn],
    ['通信エラー', () => (async () => Promise.reject(new TypeError('network'))) as unknown as typeof fetch],
  ])('%s のときは通さない（障害時は失敗に倒す）', async (_, make) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await createTurnstileVerifier(make())(input())).toBe(false);
  });

  it('secret・response・remoteip・idempotency_key を送り、タイムアウトを付ける', async () => {
    const { fn, calls } = fakeFetch({ success: true, hostname: 'localhost', action: 'login' });
    await createTurnstileVerifier(fn)(input());
    expect(calls).toHaveLength(1);
    const call = calls[0] as (typeof calls)[number];
    expect(call.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(call.init.method).toBe('POST');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    const form = call.init.body as URLSearchParams;
    expect(form.get('secret')).toBe(REAL_SECRET);
    expect(form.get('response')).toBe('tok');
    expect(form.get('remoteip')).toBe('203.0.113.5');
    expect(form.get('idempotency_key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('IP が分からないときは remoteip を送らない', async () => {
    const { fn, calls } = fakeFetch({ success: true, hostname: 'localhost', action: 'login' });
    await createTurnstileVerifier(fn)(input({ remoteIp: null }));
    expect((calls[0]?.init.body as URLSearchParams).has('remoteip')).toBe(false);
  });
});

describe('POST /api/auth/login-link の Turnstile', () => {
  const setup = (result: boolean) => {
    const seen: TurnstileInput[] = [];
    const app = createApp({
      getProvider: providerFromEnv,
      verifyTurnstile: async (i) => {
        seen.push(i);
        return result;
      },
    });
    return { app, seen };
  };
  const mailLogs = (log: ReturnType<typeof vi.spyOn>) =>
    log.mock.calls.filter((c: unknown[]) => String(c[0]).includes('dev_login_link')).length;

  it('検証に失敗したら 403 で、メールを送らない', async () => {
    const { app } = setup(false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await postJson(app, '/api/auth/login-link', { email: uniqueEmail(), turnstileToken: 'bad', ...CONSENT });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'turnstile_failed' });
    expect(mailLogs(log)).toBe(0);
  });

  it.each([
    ['トークンなし', {}],
    ['空のトークン', { turnstileToken: '' }],
    ['文字列でない', { turnstileToken: 123 }],
    ['2,048文字を超える', { turnstileToken: 'a'.repeat(2049) }],
  ])('%s は検証を呼ばずに 403', async (_, extra) => {
    const { app, seen } = setup(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await postJson(app, '/api/auth/login-link', { email: uniqueEmail(), ...CONSENT, ...extra });
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
    expect(mailLogs(log)).toBe(0);
  });

  it('検証には、秘密鍵・APP_ORIGIN のホスト名・接続元の IP を渡す', async () => {
    const { app, seen } = setup(true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ip = randomTestIp();
    const res = await postJson(
      app,
      '/api/auth/login-link',
      { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
      { 'cf-connecting-ip': ip },
    );
    expect(res.status).toBe(200);
    expect(seen).toEqual([
      { secret: testEnv.TURNSTILE_SECRET_KEY, token: TURNSTILE_OK, expectedHostname: 'localhost', remoteIp: ip },
    ]);
  });

  it('秘密鍵が未設定なら 503（Turnstile を素通りさせない）', async () => {
    const { app, seen } = setup(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await postJson(
      app,
      '/api/auth/login-link',
      { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
      {},
      { ...testEnv, TURNSTILE_SECRET_KEY: '' },
    );
    expect(res.status).toBe(503);
    expect(seen).toHaveLength(0);
  });
});

describe('GET /api/config', () => {
  it('サイトキーを返す', async () => {
    const res = await createApp().request('/api/config', {}, testEnv);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ turnstileSiteKey: testEnv.TURNSTILE_SITE_KEY });
  });

  it('サイトキーが未設定なら 503', async () => {
    const res = await createApp().request('/api/config', {}, { ...testEnv, TURNSTILE_SITE_KEY: '' });
    expect(res.status).toBe(503);
  });
});
