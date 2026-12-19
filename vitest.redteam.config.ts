import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// レッドチーム（付録B）のテスト専用の設定。`npm run redteam` から使う。
// REDTEAM_MODE=live で実 API を呼ぶ（費用あり）。mock なら費用なしで仕組みだけを動かす。未指定なら何もしない
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          REDTEAM_MODE: process.env.REDTEAM_MODE ?? '',
        },
      },
    })),
  ],
  test: {
    include: ['test/redteam/**/*.live.test.ts'],
    setupFiles: ['./test/setup/apply-migrations.ts'],
    reporters: ['default', './test/redteam/reporter.ts'],
  },
});
