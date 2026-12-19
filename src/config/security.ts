// 応答に付けるセキュリティヘッダ（CLAUDE.md 5.4、docs/design/m8-ui.md 6章）。
// 画面のヘッダは public/_headers に書く（静的ファイルには Worker のコードが通らないため）。
// ここの値と _headers の値は、test/security-headers.test.ts で照合する

/**
 * 画面（静的ファイル）の CSP。インラインのスクリプトとスタイルは使わない。
 * Turnstile は、Cloudflare の CSP の案内（許可リスト方式）にあるとおり、script-src と frame-src だけを許す
 */
export const pageSecurityHeaders = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self' https://challenges.cloudflare.com",
    'frame-src https://challenges.cloudflare.com',
    "connect-src 'self'",
    "img-src 'self'",
    "media-src 'self'",
    "style-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
} as const;

/** API（JSON・SSE）の応答のヘッダ。文書として表示されることはないので、何も読み込ませない */
export const apiSecurityHeaders = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;
