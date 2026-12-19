import { Hono } from 'hono';
import { type AuthEnv, createAuthRoute } from './auth/route';
import { type AuthVariables, loadSession } from './auth/session';
import { type WebhookEnv, createStripeWebhookRoute } from './billing/webhook-route';
import { type ChatEnv, type ChatRouteDeps, createChatRoute } from './chat/route';
import { requestGuard } from './lib/request-guard';
import { providerFromEnv } from './llm';

export type AppEnv = Env & ChatEnv & AuthEnv & WebhookEnv;

export const createApp = (deps: ChatRouteDeps = { getProvider: providerFromEnv }) => {
  const app = new Hono<{ Bindings: AppEnv; Variables: AuthVariables }>();

  // Stripe の Webhook はブラウザからではなく Stripe から届き、署名で認証する（billing/webhook-route.ts）
  app.use('/api/*', requestGuard({ exemptPaths: ['/api/stripe/webhook'] }));
  app.use('/api/*', loadSession);

  app.get('/api/health', (c) => c.json({ status: 'ok' }));
  app.route('/api', createAuthRoute());
  app.route('/api/chat', createChatRoute(deps));
  app.route('/api/stripe', createStripeWebhookRoute());

  // 未定義の API はアセット側にフォールバックさせず、JSON の 404 を返す。
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  return app;
};
