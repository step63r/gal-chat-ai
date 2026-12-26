// 比較の実行時の指定（vitest.compare.config.ts で注入する）の型
declare namespace Cloudflare {
  interface Env {
    COMPARE_MODE?: string;
    COMPARE_VARIANTS?: string;
    COMPARE_SET?: string;
    COMPARE_SAMPLES?: string;
    COMPARE_CAP_USD?: string;
    COMPARE_SPENT_MICRO_USD?: string;
  }
}
