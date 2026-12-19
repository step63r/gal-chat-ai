import { Hono } from 'hono';
import { getBalance } from '../credits/ledger';
import { isDisposableEmail, parseEmail } from './email';
import { type MailerEnv, mailerFromEnv } from './mailer';
import { type AuthVariables, createSession, requireUser, revokeCurrentSession, setSessionCookie } from './session';
import { consumeLoginToken, issueLoginToken } from './tokens';
import { findOrCreateUser } from './users';

export type AuthEnv = MailerEnv & { DB: D1Database };

const readJson = async (req: Request): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await req.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{20,100}$/;

export const createAuthRoute = () => {
  const route = new Hono<{ Bindings: AuthEnv; Variables: AuthVariables }>();

  route.post('/auth/login-link', async (c) => {
    const body = await readJson(c.req.raw);
    const email = parseEmail(body?.email);
    if (!email) return c.json({ error: 'invalid_email' }, 400);
    if (isDisposableEmail(email)) return c.json({ error: 'disposable_email' }, 400);

    const mailer = mailerFromEnv(c.env);
    if (!mailer || !c.env.APP_ORIGIN) {
      console.error(JSON.stringify({ event: 'auth_config_error' }));
      return c.json({ error: 'unavailable' }, 503);
    }

    // 上限に達していても同じ応答を返す。登録済みかどうかも応答からは分からないようにする
    const token = await issueLoginToken(c.env.DB, email, Date.now());
    if (token) {
      // リンクは Host ヘッダではなく設定値から作る（Host を偽装したフィッシング用リンクを送らせないため）。
      // トークンは # 以降に置き、サーバのアクセスログや Referer に残らないようにする
      const url = `${c.env.APP_ORIGIN}/auth/verify.html#token=${token}`;
      try {
        await mailer.sendLoginLink(email, url);
      } catch {
        console.error(JSON.stringify({ event: 'mail_send_failed', mailer: mailer.name }));
        return c.json({ error: 'unavailable' }, 503);
      }
    }
    return c.json({ ok: true });
  });

  route.post('/auth/verify', async (c) => {
    const body = await readJson(c.req.raw);
    const token = body?.token;
    if (typeof token !== 'string' || !TOKEN_FORMAT.test(token)) return c.json({ error: 'invalid_token' }, 400);

    const now = Date.now();
    const email = await consumeLoginToken(c.env.DB, token, now);
    if (!email) return c.json({ error: 'invalid_token' }, 400);

    const user = await findOrCreateUser(c.env.DB, email, now);
    if (user.status !== 'active') return c.json({ error: 'account_suspended' }, 403);

    setSessionCookie(c, await createSession(c.env.DB, user.id, now));
    return c.json({ ok: true });
  });

  route.post('/auth/logout', async (c) => {
    await revokeCurrentSession(c, Date.now());
    return c.json({ ok: true });
  });

  route.get('/me', requireUser, async (c) => {
    // requireUser を通っているので user はある
    const user = c.var.user as NonNullable<typeof c.var.user>;
    // role は画面に出す必要がないので返さない
    return c.json({ email: user.email, balance: (await getBalance(c.env.DB, user.id)) ?? 0 });
  });

  return route;
};
