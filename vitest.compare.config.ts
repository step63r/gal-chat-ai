import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// プロンプトとモデルの比較（Issue #15）専用の設定。`npm run compare` から使う。
// COMPARE_MODE=live で実 API を呼ぶ（費用あり）。mock なら費用なし。未指定なら何もしない

// 費用の上限は実行をまたいだ合計にかけるので、保存済みの結果から使った分を数える
const spentMicroUsd = () => {
  const dir = 'redteam-results/compare';
  if (!existsSync(dir)) return 0;
  return readdirSync(dir)
    .filter((f) => f.endsWith('-live-key.json'))
    .reduce((sum, f) => sum + (JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as { costMicroUsd: number }).costMicroUsd, 0);
};

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          COMPARE_MODE: process.env.COMPARE_MODE ?? '',
          COMPARE_VARIANTS: process.env.COMPARE_VARIANTS ?? '',
          COMPARE_SET: process.env.COMPARE_SET ?? '',
          COMPARE_SAMPLES: process.env.COMPARE_SAMPLES ?? '',
          COMPARE_CAP_USD: process.env.COMPARE_CAP_USD ?? '',
          COMPARE_SPENT_MICRO_USD: String(spentMicroUsd()),
        },
      },
    })),
  ],
  test: {
    include: ['test/compare/**/*.live.ts'],
    setupFiles: ['./test/setup/apply-migrations.ts'],
    reporters: ['default', './test/compare/reporter.ts'],
    // テストが出す結果の行は対応表と返答を含むので、画面に出さない（レポーターには届く）
    silent: true,
  },
});
