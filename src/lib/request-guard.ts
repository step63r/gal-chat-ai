import type { MiddlewareHandler } from 'hono';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 状態を変える API への CSRF 対策。
 *
 * 1. Content-Type を application/json に限る。ブラウザが他サイトから JSON を送るには CORS の
 *    事前確認（preflight）が必要で、このアプリは CORS を許可しないので、他サイトからは送れない。
 * 2. 念のため、ブラウザが付ける Origin / Sec-Fetch-Site が自サイト以外を示していたら拒否する。
 *    比較の基準はリクエストの URL ではなく APP_ORIGIN（プロキシ越しでも変わらない値）。
 *
 * Hono 標準の csrf ミドルウェアは、フォーム系の Content-Type のときしか検査しないため使っていない。
 *
 * exemptPaths は、ブラウザではなく外部サービスから呼ばれ、別の方法（署名）で認証するパスだけに使う。
 */
export const requestGuard =
  (opts: { exemptPaths?: readonly string[] } = {}): MiddlewareHandler<{ Bindings: { APP_ORIGIN?: string } }> =>
  async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();
    if (opts.exemptPaths?.includes(c.req.path)) return next();

    const contentType = c.req.header('content-type') ?? '';
    if (!/^application\/json\b/i.test(contentType)) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }

    const origin = c.req.header('origin');
    if (origin !== undefined && origin !== c.env.APP_ORIGIN) return c.json({ error: 'forbidden' }, 403);

    const site = c.req.header('sec-fetch-site');
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return c.json({ error: 'forbidden' }, 403);

    return next();
  };
