import { Hono } from 'hono';
import { type ChatEnv, type ChatRouteDeps, createChatRoute } from './chat/route';
import { providerFromEnv } from './llm';

export type AppEnv = Env & ChatEnv;

export const createApp = (deps: ChatRouteDeps = { getProvider: providerFromEnv }) => {
  const app = new Hono<{ Bindings: AppEnv }>();

  app.get('/api/health', (c) => c.json({ status: 'ok' }));
  app.route('/api/chat', createChatRoute(deps));

  // 未定義の API はアセット側にフォールバックさせず、JSON の 404 を返す。
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  return app;
};
