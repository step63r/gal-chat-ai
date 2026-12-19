import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { creditConfig } from '../src/config/credits';
import { authConfig } from '../src/config/auth';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { sha256Hex } from '../src/lib/crypto';
import {
  CONSENT,
  ORIGIN,
  TURNSTILE_OK,
  createAuthTestApp,
  login,
  postJson,
  requestLoginToken,
  sessionCookieFrom,
  testEnv,
  uniqueEmail,
} from './helpers/auth';

const app = createAuthTestApp();
const me = (sid?: string) =>
  app.request('/api/me', { headers: sid ? { cookie: `__Host-sid=${sid}` } : {} }, testEnv);
const userIdOf = async (email: string) =>
  (await env.DB.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<{ id: string }>())?.id;

afterEach(() => vi.restoreAllMocks());

describe('POST /api/auth/login-link', () => {
  it('登録済みかどうかで応答が変わらない', async () => {
    const registered = uniqueEmail();
    await login(app, registered);
    const a = await postJson(app, '/api/auth/login-link', { email: registered, turnstileToken: TURNSTILE_OK, ...CONSENT });
    const b = await postJson(app, '/api/auth/login-link', { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await a.json()).toEqual(await b.json());
  });

  it('15分に4回目はリンクを発行しないが、応答は同じ', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < authConfig.loginLinkLimit.max; i++) {
      expect(await requestLoginToken(app, email)).not.toBeNull();
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await postJson(app, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...CONSENT });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(log.mock.calls.some((c) => String(c[0]).includes('dev_login_link'))).toBe(false);
  });

  it('同時に要求されても上限を超えて発行しない', async () => {
    const email = uniqueEmail();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await Promise.all(Array.from({ length: 6 }, () => postJson(app, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...CONSENT })));
    const issued = log.mock.calls.filter((c) => String(c[0]).includes('dev_login_link')).length;
    expect(issued).toBe(authConfig.loginLinkLimit.max);
  });

  it('不正なメールアドレスは 400', async () => {
    const res = await postJson(app, '/api/auth/login-link', { email: 'not-an-email', turnstileToken: TURNSTILE_OK, ...CONSENT });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_email' });
  });

  it('使い捨てメールは 400', async () => {
    const res = await postJson(app, '/api/auth/login-link', { email: uniqueEmail('0-mail.com'), turnstileToken: TURNSTILE_OK, ...CONSENT });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'disposable_email' });
  });

  it('リンクは Host ヘッダではなく APP_ORIGIN から作る', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await app.request(
      'https://evil.example/api/auth/login-link',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'evil.example' },
        body: JSON.stringify({ email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT }),
      },
      testEnv,
    );
    const url = JSON.parse(String(log.mock.calls[0]?.[0])).url as string;
    expect(url.startsWith(`${ORIGIN}/auth/verify.html#token=`)).toBe(true);
  });

  it('APP_ORIGIN がローカルでないのに MAILER=log なら 503（トークンをログに出さない）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await postJson(
      app,
      '/api/auth/login-link',
      { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
      { origin: 'https://example.com' },
      { ...testEnv, APP_ORIGIN: 'https://example.com' },
    );
    expect(res.status).toBe(503);
    expect(log).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/verify', () => {
  it('初回は登録され、無償配布で残高が10になり、台帳と一致する', async () => {
    const email = uniqueEmail();
    const sid = await login(app, email);
    const res = await me(sid);
    expect(await res.json()).toEqual({ email, balance: creditConfig.signupGrant });
    const id = (await userIdOf(email)) as string;
    expect(await ledgerSum(env.DB, id)).toBe(await getBalance(env.DB, id));
  });

  it('2回目のログインでは配布しない', async () => {
    const email = uniqueEmail();
    await login(app, email);
    const sid = await login(app, email);
    expect(await (await me(sid)).json()).toMatchObject({ balance: creditConfig.signupGrant });
  });

  it('同じ受信箱の別名（+タグ、Gmail のドット違い）では、別ユーザでも2回目は配らない', async () => {
    const base = `t${crypto.randomUUID().slice(0, 8)}`;
    const first = await login(app, `${base}@gmail.com`);
    const plus = await login(app, `${base}+again@gmail.com`);
    const dotted = await login(app, `${base.slice(0, 3)}.${base.slice(3)}@googlemail.com`);
    expect(await (await me(first)).json()).toMatchObject({ balance: creditConfig.signupGrant });
    expect(await (await me(plus)).json()).toMatchObject({ balance: 0 });
    expect(await (await me(dotted)).json()).toMatchObject({ balance: 0 });
  });

  it('トークンは1回しか使えない（同時に2回送っても成功は1回）', async () => {
    const token = (await requestLoginToken(app, uniqueEmail())) as string;
    const results = await Promise.all([
      postJson(app, '/api/auth/verify', { token }),
      postJson(app, '/api/auth/verify', { token }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('期限切れのトークンは 400', async () => {
    const email = uniqueEmail();
    const token = (await requestLoginToken(app, email)) as string;
    await env.DB.prepare(`UPDATE login_tokens SET expires_at = ? WHERE token_hash = ?`)
      .bind(Date.now() - 1, await sha256Hex(token))
      .run();
    const res = await postJson(app, '/api/auth/verify', { token });
    expect(res.status).toBe(400);
    expect(sessionCookieFrom(res)).toBeNull();
  });

  it.each([
    ['存在しないトークン', 'A'.repeat(43)],
    ['形式が違う', 'bad token!'],
    ['文字列でない', 12345],
  ])('%s は 400', async (_, token) => {
    const res = await postJson(app, '/api/auth/verify', { token });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_token' });
  });

  it('停止中のユーザはログインできない', async () => {
    const email = uniqueEmail();
    await login(app, email);
    await env.DB.prepare(`UPDATE users SET status = 'suspended' WHERE email = ?`).bind(email).run();
    const token = (await requestLoginToken(app, email)) as string;
    const res = await postJson(app, '/api/auth/verify', { token });
    expect(res.status).toBe(403);
    expect(sessionCookieFrom(res)).toBeNull();
  });

  it('セッション Cookie は __Host- 付き・HttpOnly・Secure・SameSite=Lax・Path=/', async () => {
    const token = (await requestLoginToken(app, uniqueEmail())) as string;
    const res = await postJson(app, '/api/auth/verify', { token });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-sid=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('DB にはトークンもセッションも平文で残らない', async () => {
    const email = uniqueEmail();
    const token = (await requestLoginToken(app, email)) as string;
    const sid = sessionCookieFrom(await postJson(app, '/api/auth/verify', { token })) as string;
    const tokenRow = await env.DB.prepare(`SELECT token_hash FROM login_tokens WHERE email = ?`).bind(email).first();
    const sessionRows = await env.DB.prepare(`SELECT id_hash FROM sessions`).all();
    expect(JSON.stringify(tokenRow)).not.toContain(token);
    expect(JSON.stringify(sessionRows.results)).not.toContain(sid);
  });
});

describe('セッション', () => {
  it('Cookie がなければ /api/me は 401', async () => {
    expect((await me()).status).toBe(401);
    expect((await me('invalid')).status).toBe(401);
  });

  it('ログアウトすると、その Cookie は使えなくなる', async () => {
    const sid = await login(app, uniqueEmail());
    expect((await me(sid)).status).toBe(200);
    const res = await postJson(app, '/api/auth/logout', {}, { cookie: `__Host-sid=${sid}` });
    expect(res.status).toBe(200);
    expect((await me(sid)).status).toBe(401);
  });

  it('期限切れのセッションは 401', async () => {
    const sid = await login(app, uniqueEmail());
    await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE id_hash = ?`)
      .bind(Date.now() - 1, await sha256Hex(sid))
      .run();
    expect((await me(sid)).status).toBe(401);
  });

  it('停止されたユーザの既存セッションは 401', async () => {
    const email = uniqueEmail();
    const sid = await login(app, email);
    await env.DB.prepare(`UPDATE users SET status = 'suspended' WHERE email = ?`).bind(email).run();
    expect((await me(sid)).status).toBe(401);
  });

  it('/api/me は role を返さない', async () => {
    const sid = await login(app, uniqueEmail());
    expect(Object.keys(await (await me(sid)).json()).sort()).toEqual(['balance', 'email']);
  });
});

describe('CSRF 対策', () => {
  it('Origin が自サイト以外の POST は 403', async () => {
    const res = await postJson(app, '/api/auth/login-link', { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT }, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('Sec-Fetch-Site が cross-site の POST は 403', async () => {
    const res = await postJson(app, '/api/auth/login-link', { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT }, { 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
  });

  it('自サイトの Origin なら通る', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await postJson(
      app,
      '/api/auth/login-link',
      { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
      { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
    );
    expect(res.status).toBe(200);
  });

  it('JSON 以外の Content-Type の POST は 415（フォームの自動送信を受け付けない）', async () => {
    const res = await app.request(
      '/api/auth/logout',
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' },
      testEnv,
    );
    expect(res.status).toBe(415);
  });
});
