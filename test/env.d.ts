import type { D1Migration } from 'cloudflare:test';

// テスト専用のバインディング（vitest.config.ts で注入する）の型
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** レッドチームテストの動かし方（vitest.redteam.config.ts で注入する）：live / mock / 空 */
      REDTEAM_MODE?: string;
      /** レッドチームテストで試すキャラ（同上）：キャラの ID / 空 */
      REDTEAM_CHARACTER?: string;
      /** レッドチームテストで実行する項目（同上）：項目の ID のカンマ区切り / 空 */
      REDTEAM_CASES?: string;
    }
  }

  // vite の機能（テストのビルドは vite が行う）。vite/client の型をまるごと入れると DOM の型まで混ざるので、使う分だけ書く
  interface ImportMeta {
    glob(pattern: string, options: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
    glob(pattern: string): Record<string, () => Promise<unknown>>;
  }
}
