import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authConfig } from '../src/config/auth';
import { creditConfig } from '../src/config/credits';
import { getBalance, ledgerSum } from '../src/credits/ledger';
import { ipHash, normalizeIp } from '../src/lib/ip';
import {
  CONSENT,
  TURNSTILE_OK,
  createAuthTestApp,
  postJson,
  randomTestIp,
  requestLoginToken,
  sessionCookieFrom,
  testEnv,
  uniqueEmail,
} from './helpers/auth';
import { createTestUser } from './helpers/db';

const app = createAuthTestApp();
const KEY = testEnv.IP_HASH_KEY;

afterEach(() => vi.restoreAllMocks());

const linkFrom = (ip: string, email = uniqueEmail()) =>
  postJson(app, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...CONSENT }, { 'cf-connecting-ip': ip });

/** ip から登録して、verify の応答とユーザ ID を返す */
const signupFrom = async (ip: string) => {
  const email = uniqueEmail();
  const token = await requestLoginToken(app, email, { 'cf-connecting-ip': ip });
  if (!token) throw new Error('no token');
  const res = await postJson(app, '/api/auth/verify', { token }, { 'cf-connecting-ip': ip });
  const row = await env.DB.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<{ id: string }>();
  return { res, body: (await res.json()) as Record<string, unknown>, userId: row?.id as string };
};

describe('normalizeIp', () => {
  it.each([
    ['203.0.113.5', '203.0.113.5'],
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::ffff:203.0.113.5', '203.0.113.5'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
  ])('%s → %s', (ip, expected) => {
    expect(normalizeIp(ip)).toBe(expected);
  });

  it.each(['unknown', '1.2.3', '256.1.1.1', '1::2::3', 'zz::1'])('IP として読めない %s は小文字の文字列のまま', (s) => {
    expect(normalizeIp(s)).toBe(s.toLowerCase());
  });
});

describe('ipHash', () => {
  it('同じ IPv6 の /64 なら同じ値、別の /64 なら別の値', async () => {
    const a = await ipHash(KEY, '2001:db8:1:2::1');
    expect(await ipHash(KEY, '2001:db8:1:2:ffff::9')).toBe(a);
    expect(await ipHash(KEY, '2001:db8:1:3::1')).not.toBe(a);
  });

  it('鍵が違えば値も違う（鍵なしでは元の IP を総当たりで探せない）', async () => {
    expect(await ipHash(KEY, '203.0.113.5')).not.toBe(await ipHash(`${KEY}x`, '203.0.113.5'));
  });
});

describe('ログインリンクの IP ごとの上限', () => {
  const mailLogs = (log: ReturnType<typeof vi.spyOn>) =>
    log.mock.calls.filter((c: unknown[]) => String(c[0]).includes('dev_login_link')).length;

  it('同じ IP から15分に11回目は 429 で、メールを送らない。別の IP は通る', async () => {
    const ip = randomTestIp();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < authConfig.loginLinkIpLimit.max; i++) {
      expect((await linkFrom(ip)).status).toBe(200);
    }
    const before = mailLogs(log);
    const res = await linkFrom(ip);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(mailLogs(log)).toBe(before);
    expect((await linkFrom(randomTestIp())).status).toBe(200);
  });

  it('同じ IPv6 の /64 の中でアドレスを替えても、同じ枠で数える', async () => {
    const prefix = randomTestIp().replace(/::1$/, '');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < authConfig.loginLinkIpLimit.max; i++) {
      expect((await linkFrom(`${prefix}::${(i + 1).toString(16)}`)).status).toBe(200);
    }
    expect((await linkFrom(`${prefix}:abcd:ef01:2345:6789`)).status).toBe(429);
  });

  it('15分より前の発行は数えない', async () => {
    const ip = randomTestIp();
    const hash = await ipHash(KEY, ip);
    const old = Date.now() - authConfig.loginLinkIpLimit.windowMs - 1000;
    const stmts = Array.from({ length: authConfig.loginLinkIpLimit.max }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO login_tokens (token_hash, email, expires_at, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)`,
      ).bind(`old-${crypto.randomUUID()}-${i}`, uniqueEmail(), old + 1, old, hash),
    );
    await env.DB.batch(stmts);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await linkFrom(ip)).status).toBe(200);
  });

  it('同時に送っても、上限を超えて発行しない', async () => {
    const ip = randomTestIp();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const results = await Promise.all(Array.from({ length: 15 }, () => linkFrom(ip)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(authConfig.loginLinkIpLimit.max);
    expect(results.filter((r) => r.status === 429)).toHaveLength(15 - authConfig.loginLinkIpLimit.max);
    expect(mailLogs(log)).toBe(authConfig.loginLinkIpLimit.max);
  });

  it('メールアドレスの上限に当たったときは、従来どおり 200（登録の有無を漏らさない）', async () => {
    const ip = randomTestIp();
    const email = uniqueEmail();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (let i = 0; i < authConfig.loginLinkLimit.max; i++) await linkFrom(ip, email);
    const res = await linkFrom(ip, email);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('DB には生の IP ではなくハッシュを保存する', async () => {
    const ip = randomTestIp();
    const email = uniqueEmail();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await linkFrom(ip, email);
    const row = await env.DB.prepare(`SELECT ip_hash FROM login_tokens WHERE email = ?`)
      .bind(email)
      .first<{ ip_hash: string }>();
    expect(row?.ip_hash).toBe(await ipHash(KEY, ip));
    expect(row?.ip_hash).not.toContain(ip.split(':')[2]);
  });

  it('IP_HASH_KEY が未設定・短すぎるなら 503', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const IP_HASH_KEY of ['', 'short-key']) {
      const res = await postJson(
        app,
        '/api/auth/login-link',
        { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
        {},
        { ...testEnv, IP_HASH_KEY },
      );
      expect(res.status).toBe(503);
    }
  });
});

describe('無償配布の IP ごとの上限', () => {
  it('同じ IP から4つ目のアカウントは作るが配らない。台帳と残高は一致する。別の IP なら配る', async () => {
    const ip = randomTestIp();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < authConfig.signupGrantIpLimit.max; i++) {
      const { body, userId } = await signupFrom(ip);
      expect(body).toEqual({ ok: true, created: true, granted: true });
      expect(await getBalance(env.DB, userId)).toBe(creditConfig.signupGrant);
    }
    const fourth = await signupFrom(ip);
    expect(fourth.res.status).toBe(200);
    expect(sessionCookieFrom(fourth.res)).not.toBeNull();
    expect(fourth.body).toEqual({ ok: true, created: true, granted: false });
    expect(await getBalance(env.DB, fourth.userId)).toBe(0);
    expect(await ledgerSum(env.DB, fourth.userId)).toBe(0);

    const other = await signupFrom(randomTestIp());
    expect(other.body).toEqual({ ok: true, created: true, granted: true });

    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM signup_grant_ips WHERE ip_hash = ?`)
      .bind(await ipHash(KEY, ip))
      .first<{ n: number }>();
    expect(rows?.n).toBe(authConfig.signupGrantIpLimit.max);
  });

  it('2回目以降のログインは created も granted も false', async () => {
    const ip = randomTestIp();
    const email = uniqueEmail();
    for (let i = 0; i < 2; i++) {
      const token = (await requestLoginToken(app, email, { 'cf-connecting-ip': ip })) as string;
      const res = await postJson(app, '/api/auth/verify', { token }, { 'cf-connecting-ip': ip });
      expect(await res.json()).toEqual(i === 0 ? { ok: true, created: true, granted: true } : { ok: true, created: false, granted: false });
    }
  });

  it('24時間より前の配布は数えない', async () => {
    const ip = randomTestIp();
    const hash = await ipHash(KEY, ip);
    const old = Date.now() - authConfig.signupGrantIpLimit.windowMs - 1000;
    const seedUser = await createTestUser();
    await env.DB.batch(
      Array.from({ length: authConfig.signupGrantIpLimit.max }, () =>
        env.DB.prepare(`INSERT INTO signup_grant_ips (ip_hash, user_id, created_at) VALUES (?, ?, ?)`).bind(
          hash,
          seedUser,
          old,
        ),
      ),
    );
    const { body } = await signupFrom(ip);
    expect(body).toMatchObject({ granted: true });
  });

  it('同じ IP から同時に登録しても、配布は上限の数まで', async () => {
    const ip = randomTestIp();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const emails = Array.from({ length: 6 }, () => uniqueEmail());
    // console.log の監視を並行に張ると互いに干渉するので、トークンの取得は順に行い、verify だけを同時に送る
    const tokens: (string | null)[] = [];
    for (const e of emails) tokens.push(await requestLoginToken(app, e, { 'cf-connecting-ip': ip }));
    expect(tokens.every((t) => t !== null)).toBe(true);
    const bodies = await Promise.all(
      tokens.map(async (token) =>
        (await postJson(app, '/api/auth/verify', { token }, { 'cf-connecting-ip': ip })).json() as Promise<{
          granted: boolean;
        }>,
      ),
    );
    expect(bodies.filter((b) => b.granted)).toHaveLength(authConfig.signupGrantIpLimit.max);
    for (const email of emails) {
      const { id } = (await env.DB.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<{ id: string }>()) as {
        id: string;
      };
      expect(await ledgerSum(env.DB, id)).toBe(await getBalance(env.DB, id));
    }
  });

  it('IP_HASH_KEY が未設定なら verify は 503 で、トークンを消費しない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const token = (await requestLoginToken(app, uniqueEmail())) as string;
    const bad = await postJson(app, '/api/auth/verify', { token }, {}, { ...testEnv, IP_HASH_KEY: '' });
    expect(bad.status).toBe(503);
    const ok = await postJson(app, '/api/auth/verify', { token });
    expect(ok.status).toBe(200);
  });
});
