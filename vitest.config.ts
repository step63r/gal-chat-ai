import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // テスト専用のバインディング。setup ファイルで D1 にマイグレーションを適用するために渡す
        bindings: { TEST_MIGRATIONS: await readD1Migrations('./migrations') },
      },
    })),
  ],
  test: {
    setupFiles: ['./test/setup/apply-migrations.ts'],
    // 実 API を呼ぶレッドチームテストは、vitest.redteam.config.ts（npm run redteam）で別に実行する
    exclude: [...configDefaults.exclude, 'test/redteam/**/*.live.test.ts'],
  },
});
