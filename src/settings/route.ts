import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type AuthVariables, requireUser } from '../auth/session';
import { isValidUserName } from '../chat/prompt';
import { personaConfig } from '../config/llm';

export type SettingsEnv = { DB: D1Database };

/**
 * ユーザの設定（今は呼び名だけ、CLAUDE.md 2.2）。
 * 呼び名はシステムプロンプトに埋め込まれる唯一のユーザ設定値なので、保存の前に必ず isValidUserName で検証する（5.3章）
 */
export const createSettingsRoute = () => {
  const route = new Hono<{ Bindings: SettingsEnv; Variables: AuthVariables }>();

  route.use('*', requireUser);

  route.get('/', (c) => {
    const user = c.var.user as NonNullable<typeof c.var.user>;
    return c.json({
      userName: user.userName,
      defaultUserName: personaConfig.defaultUserName,
      maxLength: personaConfig.userNameMaxLength,
    });
  });

  route.put(
    '/',
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const user = c.var.user as NonNullable<typeof c.var.user>;
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'invalid_body' }, 400);
      }
      if (typeof body !== 'object' || body === null || !('userName' in body)) {
        return c.json({ error: 'invalid_body' }, 400);
      }
      const raw = (body as { userName: unknown }).userName;
      if (raw !== null && typeof raw !== 'string') return c.json({ error: 'invalid_user_name' }, 400);

      // 全角英数などは NFKC でそろえてから検証する（見た目が同じ別の文字で検証をすり抜けさせないため）。
      // 前後の空白は誤入力として許さず 400 にする（黙って削ると、保存された値が入力と違ってしまう）
      const normalized = raw === null ? '' : raw.normalize('NFKC');
      // 空なら既定の呼び名に戻す
      const userName = normalized === '' ? null : normalized;
      if (userName !== null && !isValidUserName(userName)) return c.json({ error: 'invalid_user_name' }, 400);

      await c.env.DB.prepare(`UPDATE users SET user_name = ? WHERE id = ?`).bind(userName, user.id).run();
      console.log(JSON.stringify({ event: 'settings_updated', userId: user.id, userNameSet: userName !== null }));
      return c.json({ userName });
    },
  );

  return route;
};
