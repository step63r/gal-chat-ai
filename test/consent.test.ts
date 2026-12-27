import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { TurnstileVerifier } from '../src/auth/turnstile';
import { legalConfig } from '../src/config/legal';
import { sha256Hex } from '../src/lib/crypto';
import { providerFromEnv } from '../src/llm';
import billingHtml from '../public/billing/index.html?raw';
import chatHtml from '../public/chat.html?raw';
import indexHtml from '../public/index.html?raw';
import loginHtml from '../public/login.html?raw';
import privacyHtml from '../public/privacy.html?raw';
import termsHtml from '../public/terms.html?raw';
import { CONSENT, TURNSTILE_OK, createAuthTestApp, login, postJson, uniqueEmail } from './helpers/auth';

afterEach(() => vi.restoreAllMocks());

const app = createAuthTestApp();

type UserConsentRow = { terms_version: string | null; terms_agreed_at: number | null; age_confirmed_at: number | null };
const consentOf = (email: string) =>
  env.DB.prepare(`SELECT terms_version, terms_agreed_at, age_confirmed_at FROM users WHERE email = ?`)
    .bind(email)
    .first<UserConsentRow>();
const tokenCount = async (email: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM login_tokens WHERE email = ?`).bind(email).first<{ n: number }>())
    ?.n ?? -1;

describe('POST /api/auth/login-link の同意の確認', () => {
  it.each([
    ['同意の項目がない', {}],
    ['18歳以上の確認がない', { termsVersion: legalConfig.termsVersion }],
    ['18歳以上の確認が false', { ageConfirmed: false, termsVersion: legalConfig.termsVersion }],
    ['18歳以上の確認が文字列の "true"', { ageConfirmed: 'true', termsVersion: legalConfig.termsVersion }],
    ['規約の版がない', { ageConfirmed: true }],
    ['規約の版が古い', { ageConfirmed: true, termsVersion: '2000-01-01' }],
    ['規約の版が文字列でない', { ageConfirmed: true, termsVersion: 20261219 }],
  ])('%s → 400 consent_required で、トークンを作らず、メールも送らず、Turnstile も呼ばない', async (_, consent) => {
    const seen: unknown[] = [];
    const verifier: TurnstileVerifier = async (i) => {
      seen.push(i);
      return true;
    };
    const spyApp = createApp({ getProvider: providerFromEnv, verifyTurnstile: verifier });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const email = uniqueEmail();

    const res = await postJson(spyApp, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...consent });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'consent_required' });
    expect(await tokenCount(email)).toBe(0);
    expect(log.mock.calls.filter((c) => String(c[0]).includes('dev_login_link'))).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });

  it('同意があれば 200 で、トークンに同意した版を記録する', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const email = uniqueEmail();
    const res = await postJson(app, '/api/auth/login-link', { email, turnstileToken: TURNSTILE_OK, ...CONSENT });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare(`SELECT terms_version FROM login_tokens WHERE email = ?`)
      .bind(email)
      .first<{ terms_version: string }>();
    expect(row?.terms_version).toBe(legalConfig.termsVersion);
  });
});

describe('POST /api/auth/verify での同意の記録', () => {
  it('新しいユーザには、作成と同時に規約の版・同意の日時・年齢の確認の日時を記録する', async () => {
    const email = uniqueEmail();
    const before = Date.now();
    await login(app, email);
    const after = Date.now();

    const row = await consentOf(email);
    expect(row?.terms_version).toBe(legalConfig.termsVersion);
    expect(row?.terms_agreed_at).toBeGreaterThanOrEqual(before);
    expect(row?.terms_agreed_at).toBeLessThanOrEqual(after);
    expect(row?.age_confirmed_at).toBe(row?.terms_agreed_at);
  });

  it('既存のユーザがログインしたら、同意の記録を新しくする（規約の改定後の同意を残すため）', async () => {
    const email = uniqueEmail();
    await login(app, email);
    await env.DB.prepare(`UPDATE users SET terms_version = 'old', terms_agreed_at = 1, age_confirmed_at = 1 WHERE email = ?`)
      .bind(email)
      .run();

    const before = Date.now();
    await login(app, email);

    const row = await consentOf(email);
    expect(row?.terms_version).toBe(legalConfig.termsVersion);
    expect(row?.terms_agreed_at).toBeGreaterThanOrEqual(before);
    expect(row?.age_confirmed_at).toBeGreaterThanOrEqual(before);
  });

  it('同意の記録がないトークン（0005 より前に発行されたもの）ではログインできない', async () => {
    const email = uniqueEmail();
    const token = `legacy${crypto.randomUUID().replaceAll('-', '')}`;
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO login_tokens (token_hash, email, expires_at, created_at, ip_hash) VALUES (?, ?, ?, ?, 'x')`,
    )
      .bind(await sha256Hex(token), email, now + 60_000, now)
      .run();

    const res = await postJson(app, '/api/auth/verify', { token });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_token' });
    expect(await consentOf(email)).toBeNull();
  });
});

describe('法務のページと同意の画面', () => {
  it('利用規約とプライバシーポリシーの版が、同意で照合する版と一致する（文面を改定したら版も上げるため）', () => {
    expect(termsHtml).toContain(`版：${legalConfig.termsVersion}`);
    expect(privacyHtml).toContain(`版：${legalConfig.termsVersion}`);
  });

  it('プライバシーポリシーに、外国にある第三者への提供と、同意を取る旨を書いている', () => {
    expect(privacyHtml).toContain('外国にある第三者への提供');
    expect(privacyHtml).toContain('同意をいただきます');
  });

  it('ログイン画面に、18歳以上の確認と、規約・プライバシーポリシーへの同意のチェックがある', () => {
    expect(loginHtml).toMatch(/<input id="age-confirmed" type="checkbox" required>/);
    expect(loginHtml).toMatch(/<input id="terms-agreed" type="checkbox" required>/);
    expect(loginHtml).toContain('href="/terms"');
    expect(loginHtml).toContain('href="/privacy"');
  });

  it.each([
    ['トップ', indexHtml],
    ['会話画面のメニュー', chatHtml],
    ['ログイン画面', loginHtml],
    ['購入画面', billingHtml],
  ])('%s から3つの法務のページに1回の操作で行ける', (_, html) => {
    for (const path of ['/terms', '/privacy', '/legal']) expect(html).toContain(`href="${path}"`);
  });

  it('購入画面に、最終確認画面の表示事項（分量・価格・支払・引渡し・撤回）を載せている', () => {
    for (const label of ['分量と価格', '支払の方法と時期', 'クレジットの付与の時期', '有効期限', '申込みの撤回・返品']) {
      expect(billingHtml).toContain(label);
    }
  });
});
