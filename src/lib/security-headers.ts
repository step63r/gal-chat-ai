import type { MiddlewareHandler } from 'hono';

/**
 * Worker が返す応答にヘッダを付ける。エラーや 401 の応答にも付けるため、next() のあとで設定する。
 * すでに同じヘッダがある応答（ほかの処理が明示的に付けたもの）は上書きしない
 */
export const securityHeaders =
  (headers: Readonly<Record<string, string>>): MiddlewareHandler =>
  async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(headers)) {
      if (!c.res.headers.has(name)) c.res.headers.set(name, value);
    }
  };
