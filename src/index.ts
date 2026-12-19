import { createApp } from './app';
import { creditConfig } from './config/credits';
import { expireDueLots } from './credits/expiry';
import { runCleanup } from './maintenance/cleanup';

const app = createApp();

export default {
  fetch: app.fetch,
  // Cron Triggers（wrangler.jsonc の triggers.crons）から呼ばれる。
  // 失効は別の時刻に分ける（D1 の1回の呼び出しで発行できる文の数の上限を、削除と分け合わないため）
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      controller.cron === creditConfig.expireCron ? expireDueLots(env.DB, Date.now()) : runCleanup(env.DB, Date.now()),
    );
  },
} satisfies ExportedHandler<Env>;
