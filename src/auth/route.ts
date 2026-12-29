import { Hono } from 'hono';
import { parseAttribution } from '../config/attribution';
import { legalConfig } from '../config/legal';
import { expireLotsForUser, listUsableLots } from '../credits/expiry';
import { getBalance } from '../credits/ledger';
import { recordFunnel } from '../funnel/record';
import { UNKNOWN_IP, clientIp, ipHash, isUsableIpHashKey } from '../lib/ip';
import { isDisposableEmail, parseEmail } from './email';
import { type MailerEnv, mailerFromEnv } from './mailer';
import { type AuthVariables, createSession, requireUser, revokeCurrentSession, setSessionCookie } from './session';
import { consumeLoginToken, issueLoginToken } from './tokens';
import { MAX_TURNSTILE_TOKEN_LENGTH, type TurnstileVerifier } from './turnstile';
import { findOrCreateUser } from './users';

export type AuthEnv = MailerEnv & {
  DB: D1Database;
  /** IP のハッシュの鍵（シークレット、32文字以上） */
  IP_HASH_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** 画面に渡す、公開してよいサイトキー */
  TURNSTILE_SITE_KEY?: string;
};

export interface AuthRouteDeps {
  verifyTurnstile: TurnstileVerifier;
}

const readJson = async (req: Request): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await req.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{20,100}$/;

const hostnameOf = (origin: string): string | null => {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
};

export const createAuthRoute = (deps: AuthRouteDeps) => {
  const route = new Hono<{ Bindings: AuthEnv; Variables: AuthVariables }>();

  route.get('/config', (c) => {
    const siteKey = c.env.TURNSTILE_SITE_KEY;
    if (!siteKey) return c.json({ error: 'unavailable' }, 503);
    return c.json({ turnstileSiteKey: siteKey });
  });

  route.post('/auth/login-link', async (c) => {
    const body = await readJson(c.req.raw);
    const email = parseEmail(body?.email);
    if (!email) return c.json({ error: 'invalid_email' }, 400);
    if (isDisposableEmail(email)) return c.json({ error: 'disposable_email' }, 400);
    // 18歳以上であることと、今の版の規約への同意がなければ受け付けない。
    // 古い版の画面からの送信も、新しい規約を見せ直すために拒否する。
    // Turnstile より先に確かめ、ユーザが解いたチャレンジを無駄にしない
    if (body?.ageConfirmed !== true || body?.termsVersion !== legalConfig.termsVersion) {
      return c.json({ error: 'consent_required' }, 400);
    }

    const mailer = mailerFromEnv(c.env);
    const expectedHostname = c.env.APP_ORIGIN ? hostnameOf(c.env.APP_ORIGIN) : null;
    const ipKey = c.env.IP_HASH_KEY;
    const turnstileSecret = c.env.TURNSTILE_SECRET_KEY;
    // 鍵の設定漏れで Turnstile や IP の上限が素通りにならないよう、どれか欠けていれば受け付けない
    if (!mailer || !expectedHostname || !isUsableIpHashKey(ipKey) || !turnstileSecret) {
      console.error(
        JSON.stringify({
          event: 'auth_config_error',
          mailer: !!mailer,
          appOrigin: !!expectedHostname,
          ipHashKey: isUsableIpHashKey(ipKey),
          turnstile: !!turnstileSecret,
        }),
      );
      return c.json({ error: 'unavailable' }, 503);
    }

    const ip = clientIp(c.req.raw);
    const turnstileToken = body?.turnstileToken;
    if (
      typeof turnstileToken !== 'string' ||
      turnstileToken.length === 0 ||
      turnstileToken.length > MAX_TURNSTILE_TOKEN_LENGTH ||
      !(await deps.verifyTurnstile({
        secret: turnstileSecret,
        token: turnstileToken,
        expectedHostname,
        remoteIp: ip === UNKNOWN_IP ? null : ip,
      }))
    ) {
      return c.json({ error: 'turnstile_failed' }, 403);
    }

    const attribution = parseAttribution(body?.attribution);
    const issued = await issueLoginToken(
      c.env.DB,
      email,
      await ipHash(ipKey, ip),
      Date.now(),
      legalConfig.termsVersion,
      attribution,
    );
    if (!issued.ok && issued.reason === 'ip_limited') {
      console.warn(JSON.stringify({ event: 'login_link_ip_limited' }));
      return c.json({ error: 'rate_limited' }, 429);
    }
    // メールアドレスの上限に達していても同じ応答を返す。登録済みかどうかも応答からは分からないようにする
    if (issued.ok) {
      const token = issued.token;
      // リンクは Host ヘッダではなく設定値から作る（Host を偽装したフィッシング用リンクを送らせないため）。
      // トークンは # 以降に置き、サーバのアクセスログや Referer に残らないようにする
      const url = `${c.env.APP_ORIGIN}/auth/verify.html#token=${token}`;
      try {
        await mailer.sendLoginLink(email, url);
      } catch {
        console.error(JSON.stringify({ event: 'mail_send_failed', mailer: mailer.name }));
        return c.json({ error: 'unavailable' }, 503);
      }
      await recordFunnel(c.env.DB, 'link_requested', attribution.source, Date.now());
    }
    return c.json({ ok: true });
  });

  route.post('/auth/verify', async (c) => {
    const body = await readJson(c.req.raw);
    const token = body?.token;
    if (typeof token !== 'string' || !TOKEN_FORMAT.test(token)) return c.json({ error: 'invalid_token' }, 400);

    // トークンを消費する前に確かめる（設定漏れのせいでリンクを無駄にさせない）
    const ipKey = c.env.IP_HASH_KEY;
    if (!isUsableIpHashKey(ipKey)) {
      console.error(JSON.stringify({ event: 'auth_config_error', ipHashKey: false }));
      return c.json({ error: 'unavailable' }, 503);
    }

    const now = Date.now();
    const consumed = await consumeLoginToken(c.env.DB, token, now);
    if (!consumed) return c.json({ error: 'invalid_token' }, 400);

    // 無償配布の IP は、リンクを開いた（アカウントを作った）側の IP で数える
    const { user, created, granted } = await findOrCreateUser(
      c.env.DB,
      consumed.email,
      await ipHash(ipKey, clientIp(c.req.raw)),
      now,
      { termsVersion: consumed.termsVersion },
      consumed.attribution,
    );
    if (created && !granted) console.warn(JSON.stringify({ event: 'signup_grant_withheld', userId: user.id }));
    if (user.status !== 'active') return c.json({ error: 'account_suspended' }, 403);

    setSessionCookie(c, await createSession(c.env.DB, user.id, now));
    await recordFunnel(c.env.DB, 'link_opened', consumed.attribution.source, now);
    return c.json({ ok: true, created, granted });
  });

  route.post('/auth/logout', async (c) => {
    await revokeCurrentSession(c, Date.now());
    return c.json({ ok: true });
  });

  route.get('/me', requireUser, async (c) => {
    // requireUser を通っているので user はある
    const user = c.var.user as NonNullable<typeof c.var.user>;
    // 期限を過ぎた分が残高に含まれて見えないよう、表示の前に失効させる
    await expireLotsForUser(c.env.DB, user.id, Date.now());
    // role は画面に出す必要がないので返さない
    return c.json({ email: user.email, balance: (await getBalance(c.env.DB, user.id)) ?? 0 });
  });

  // 残高と、期限ごとの内訳（購入画面で表示する）
  route.get('/credits', requireUser, async (c) => {
    const user = c.var.user as NonNullable<typeof c.var.user>;
    const now = Date.now();
    await expireLotsForUser(c.env.DB, user.id, now);
    return c.json({
      balance: (await getBalance(c.env.DB, user.id)) ?? 0,
      lots: await listUsableLots(c.env.DB, user.id, now),
    });
  });

  return route;
};
