import { createApp } from './app';
import { runCleanup } from './maintenance/cleanup';

const app = createApp();

export default {
  fetch: app.fetch,
  // Cron Triggers（wrangler.jsonc の triggers.crons）から呼ばれる
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runCleanup(env.DB, Date.now()));
  },
} satisfies ExportedHandler<Env>;
