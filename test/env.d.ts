import type { D1Migration } from 'cloudflare:test';

// テスト専用のバインディング（vitest.config.ts で注入する）の型
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
