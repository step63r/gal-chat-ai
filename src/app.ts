import { Hono } from 'hono';
import { createAdminRoute } from './admin/route';
import { type AuthEnv, type AuthRouteDeps, createAuthRoute } from './auth/route';
import { type AuthVariables, loadSession } from './auth/session';
import { verifyTurnstile } from './auth/turnstile';
import { type BillingEnv, type BillingRouteDeps, createBillingRoute } from './billing/route';
import { gatewayFromEnv } from './billing/stripe';
import { type WebhookEnv, createStripeWebhookRoute } from './billing/webhook-route';
import { type ChatEnv, type ChatRouteDeps, createChatRoute } from './chat/route';
import { createFunnelRoute } from './funnel/route';
import { requestGuard } from './lib/request-guard';
import { securityHeaders } from './lib/security-headers';
import { apiSecurityHeaders } from './config/security';
import { supportCategoryLabels, supportConfig } from './config/support';
import { providerFromEnv } from './llm';
import { type SettingsEnv, createSettingsRoute } from './settings/route';

export type AppEnv = Env & ChatEnv & AuthEnv & WebhookEnv & BillingEnv & SettingsEnv;

// 外部サービス（LLM、Stripe、Turnstile）はテストで差し替えられるようにする
export type AppDeps = ChatRouteDeps & Partial<BillingRouteDeps> & Partial<AuthRouteDeps>;

export const createApp = (deps: AppDeps = { getProvider: providerFromEnv }) => {
  const app = new Hono<{ Bindings: AppEnv; Variables: AuthVariables }>();

  // 401・404・エラーの応答にも付けるよう、ほかのミドルウェアより前（外側）に置く
  app.use('/api/*', securityHeaders(apiSecurityHeaders));
  // Stripe の Webhook はブラウザからではなく Stripe から届き、署名で認証する（billing/webhook-route.ts）
  app.use('/api/*', requestGuard({ exemptPaths: ['/api/stripe/webhook'] }));
  app.use('/api/*', loadSession);

  app.get('/api/health', (c) => c.json({ status: 'ok' }));
  // 重い相談のときの公的な相談窓口。困っている人がすぐ見られるよう、ログインなしで返す
  app.get('/api/support', (c) =>
    c.json({
      checkedAt: supportConfig.checkedAt,
      categories: supportCategoryLabels,
      contacts: supportConfig.contacts.map(({ source: _source, ...rest }) => rest),
    }),
  );
  app.route('/api', createAuthRoute({ verifyTurnstile: deps.verifyTurnstile ?? verifyTurnstile }));
  app.route('/api/chat', createChatRoute(deps));
  app.route('/api/settings', createSettingsRoute());
  app.route('/api/funnel', createFunnelRoute());
  app.route('/api/admin', createAdminRoute());
  app.route('/api/stripe', createStripeWebhookRoute());
  app.route('/api/billing', createBillingRoute({ getStripe: deps.getStripe ?? gatewayFromEnv }));

  // 未定義の API はアセット側にフォールバックさせず、JSON の 404 を返す。
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  return app;
};
