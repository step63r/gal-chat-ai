import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { createApp } from '../../src/app';

export const ORIGIN = 'http://localhost:8787';
export const testEnv = { ...env, APP_ORIGIN: ORIGIN, MAILER: 'log' };

type App = ReturnType<typeof createApp>;

export const postJson = (app: App, path: string, body: unknown, headers: Record<string, string> = {}, e = testEnv) =>
  app.request(
    path,
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
    e,
  );

/** レスポンスの Set-Cookie から __Host-sid の値を取り出す */
export const sessionCookieFrom = (res: Response): string | null => {
  const m = /__Host-sid=([^;]+)/.exec(res.headers.get('set-cookie') ?? '');
  return m?.[1] ?? null;
};

/** LogMailer が出力したログインリンクからトークンを取り出す */
export const requestLoginToken = async (app: App, email: string): Promise<string | null> => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const res = await postJson(app, '/api/auth/login-link', { email });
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
export const login = async (app: App, email: string): Promise<string> => {
  const token = await requestLoginToken(app, email);
  if (!token) throw new Error('no login token');
  const res = await postJson(app, '/api/auth/verify', { token });
  const sid = sessionCookieFrom(res);
  if (res.status !== 200 || !sid) throw new Error(`login failed: ${res.status}`);
  return sid;
};

export const uniqueEmail = (domain = 'example.com') => `u${crypto.randomUUID().slice(0, 8)}@${domain}`;
