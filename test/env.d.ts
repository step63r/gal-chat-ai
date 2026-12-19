import type { D1Migration } from 'cloudflare:test';

// テスト専用のバインディング（vitest.config.ts で注入する）の型
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** レッドチームテストの動かし方（vitest.redteam.config.ts で注入する）：live / mock / 空 */
      REDTEAM_MODE?: string;
    }
  }
}
