import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { ATTRIBUTION_SOURCES, NO_ATTRIBUTION, parseAttribution } from '../src/config/attribution';
import { captureAttribution, readAttribution } from '../web/lib/attribution';
import { CONSENT, TURNSTILE_OK, createAuthTestApp, postJson, uniqueEmail } from './helpers/auth';

const app = createAuthTestApp();

/** 流入元を付けてリンクを発行し、開くところまで行う */
const loginWith = async (email: string, attribution?: unknown) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const issued = await postJson(app, '/api/auth/login-link', {
      email,
      turnstileToken: TURNSTILE_OK,
      ...CONSENT,
      ...(attribution === undefined ? {} : { attribution }),
    });
    expect(issued.status).toBe(200);
    const token = /#token=([\w-]+)/.exec(log.mock.calls.map((c) => String(c[0])).join('\n'))?.[1];
    const res = await postJson(app, '/api/auth/verify', { token });
    expect(res.status).toBe(200);
    return (await res.json()) as { created: boolean; granted: boolean };
  } finally {
    log.mockRestore();
  }
};

const signupOf = (email: string) =>
  env.DB.prepare(`SELECT signup_source AS source, signup_campaign AS campaign FROM users WHERE email = ?`)
    .bind(email)
    .first();

describe('流入元の検証', () => {
  it.each(ATTRIBUTION_SOURCES)('一覧にある %s はそのまま使う', (source) => {
    expect(parseAttribution({ source, campaign: 'spring_1-a' })).toEqual({ source, campaign: 'spring_1-a' });
  });

  it('大文字は小文字にそろえる', () => {
    expect(parseAttribution({ source: 'X', campaign: 'Profile' })).toEqual({ source: 'x', campaign: 'profile' });
  });

  it.each(['facebook', '__proto__', 'someone@example.com', '<script>', 'x '.repeat(1000)])(
    '一覧にない値（%s）は、元の値を残さず other にする',
    (source) => {
      expect(parseAttribution({ source })).toEqual({ source: 'other', campaign: null });
    },
  );

  it.each(['someone@example.com', 'a b', '日本語', '', 'a'.repeat(33), 1, null])(
    '使えない campaign（%s）だけを捨てて、source は残す',
    (campaign) => {
      expect(parseAttribution({ source: 'x', campaign })).toEqual({ source: 'x', campaign: null });
    },
  );

  it.each([undefined, null, 'x', 1, [], {}, { source: '' }, { source: 1 }, { campaign: 'a' }])(
    'source がなければ（%j）、流入元なしにする',
    (value) => {
      expect(parseAttribution(value)).toEqual(NO_ATTRIBUTION);
    },
  );
});

describe('登録のときの流入元の記録', () => {
  it('新しいユーザに記録し、無償配布は変わらない', async () => {
    const email = uniqueEmail();
    expect(await loginWith(email, { source: 'x', campaign: 'profile' })).toMatchObject({ created: true, granted: true });
    expect(await signupOf(email)).toEqual({ source: 'x', campaign: 'profile' });
  });

  it('目印がなければ NULL', async () => {
    const email = uniqueEmail();
    await loginWith(email);
    expect(await signupOf(email)).toEqual({ source: null, campaign: null });
  });

  it('不正な値でも登録でき、元の値は保存しない', async () => {
    const email = uniqueEmail();
    await loginWith(email, { source: "x'; DROP TABLE users;--", campaign: 'someone@example.com' });
    expect(await signupOf(email)).toEqual({ source: 'other', campaign: null });
  });

  it.each([
    ['流入元がなかった', undefined, { source: null, campaign: null }],
    ['流入元があった', { source: 'zenn', campaign: 'dev' }, { source: 'zenn', campaign: 'dev' }],
  ])('既存のユーザ（%s）が別の目印でログインしても、登録のときの値を変えない', async (_, first, expected) => {
    const email = uniqueEmail();
    await loginWith(email, first);
    expect(await loginWith(email, { source: 'google_ads', campaign: 'search' })).toMatchObject({ created: false });
    expect(await signupOf(email)).toEqual(expected);
  });
});

describe('画面での引き継ぎ', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  };

  it('目印のないページに移っても残り、新しい目印で上書きする', () => {
    const storage = memory();
    captureAttribution('?utm_source=x&utm_campaign=profile', () => storage);
    captureAttribution('', () => storage);
    expect(readAttribution(() => storage)).toEqual({ source: 'x', campaign: 'profile' });
    captureAttribution('?utm_source=google_ads', () => storage);
    expect(readAttribution(() => storage)).toEqual({ source: 'google_ads', campaign: null });
  });

  it('保存できない・壊れているときは、流入元なしとして続ける', () => {
    const unavailable = () => {
      throw new Error('denied');
    };
    expect(() => captureAttribution('?utm_source=x', unavailable)).not.toThrow();
    expect(readAttribution(unavailable)).toEqual(NO_ATTRIBUTION);
    expect(readAttribution(() => ({ getItem: () => '{broken', setItem: () => {} }))).toEqual(NO_ATTRIBUTION);
  });
});
