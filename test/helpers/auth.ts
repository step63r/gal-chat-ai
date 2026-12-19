import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import type { TurnstileVerifier } from '../../src/auth/turnstile';
import { legalConfig } from '../../src/config/legal';
import { providerFromEnv } from '../../src/llm';

export const ORIGIN = 'http://localhost:8787';
export const testEnv = {
  ...env,
  APP_ORIGIN: ORIGIN,
  MAILER: 'log',
  // テスト専用の値。.dev.vars の有無にテストの結果を左右させない
  IP_HASH_KEY: 'test-ip-hash-key-0123456789abcdef0123456789',
  TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
};

type App = ReturnType<typeof createApp>;

/** ログインリンクの発行に必要な、18歳以上の確認と今の版の規約への同意 */
export const CONSENT = { ageConfirmed: true, termsVersion: legalConfig.termsVersion } as const;

/** フェイクの Turnstile が通すトークン。これ以外は失敗にする */
export const TURNSTILE_OK = 'test-turnstile-ok';
export const fakeTurnstile: TurnstileVerifier = async ({ token }) => token === TURNSTILE_OK;

/** siteverify を呼ばない（ネットワークに出ない）app */
export const createAuthTestApp = () => createApp({ getProvider: providerFromEnv, verifyTurnstile: fakeTurnstile });

/**
 * リクエストごとに別の IP（文書用の 2001:db8::/32 の中の、別々の /64）にする。
 * D1 はテストファイル単位でしか分離されないため、IP ごとの上限にテスト同士が干渉しないようにする
 */
export const randomTestIp = () => {
  const [a, b] = crypto.getRandomValues(new Uint16Array(2));
  return `2001:db8:${(a as number).toString(16)}:${(b as number).toString(16)}::1`;
};

export const postJson = (app: App, path: string, body: unknown, headers: Record<string, string> = {}, e = testEnv) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomTestIp(), ...headers },
      body: JSON.stringify(body),
    },
    e,
  );

/** レスポンスの Set-Cookie から __Host-sid の値を取り出す */
export const sessionCookieFrom = (res: Response): string | null => {
  const m = /__Host-sid=([^;]+)/.exec(res.headers.get('set-cookie') ?? '');
  return m?.[1] ?? null;
};

/** LogMailer が出力したログインリンクからトークンを取り出す */
export const requestLoginToken = async (
  app: App,
  email: string,
  headers: Record<string, string> = {},
): Promise<string | null> => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const res = await postJson(app, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...CONSENT }, headers);
    if (res.status !== 200) return null;
    for (const call of log.mock.calls) {
      const entry = JSON.parse(String(call[0]));
      if (entry.event === 'dev_login_link') return /#token=([A-Za-z0-9_-]+)$/.exec(entry.url)?.[1] ?? null;
    }
    return null;
  } finally {
    log.mockRestore();
  }
};

/** 登録（またはログイン）してセッション Cookie の値を返す */
export const login = async (app: App, email: string, headers: Record<string, string> = {}): Promise<string> => {
  const token = await requestLoginToken(app, email, headers);
  if (!token) throw new Error('no login token');
  const res = await postJson(app, '/api/auth/verify', { token }, headers);
  const sid = sessionCookieFrom(res);
  if (res.status !== 200 || !sid) throw new Error(`login failed: ${res.status}`);
  return sid;
};

export const uniqueEmail = (domain = 'example.com') => `u${crypto.randomUUID().slice(0, 8)}@${domain}`;
