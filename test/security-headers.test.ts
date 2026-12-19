import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import headersFile from '../public/_headers?raw';
import { apiSecurityHeaders, pageSecurityHeaders } from '../src/config/security';

const expectApiHeaders = (res: Response) => {
  for (const [name, value] of Object.entries(apiSecurityHeaders)) {
    expect(res.headers.get(name), name).toBe(value);
  }
};

describe('API の応答のセキュリティヘッダ', () => {
  it('200 の応答に付く', async () => {
    const res = await exports.default.fetch('http://example.com/api/health');
    expect(res.status).toBe(200);
    expectApiHeaders(res);
  });

  it('未定義の API の 404 にも付く', async () => {
    const res = await exports.default.fetch('http://example.com/api/does-not-exist');
    expect(res.status).toBe(404);
    expectApiHeaders(res);
  });

  it('未ログインの 401 にも付く', async () => {
    const res = await exports.default.fetch('http://example.com/api/me');
    expect(res.status).toBe(401);
    expectApiHeaders(res);
  });

  it('API の CSP は何も読み込ませず、枠への埋め込みも禁じる', () => {
    const csp = apiSecurityHeaders['Content-Security-Policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});

/** _headers の `/*` のブロックを、ヘッダ名と値の組に読む */
const parseHeadersFile = (text: string): Record<string, string> => {
  const result: Record<string, string> = {};
  let inAll = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (!/^\s/.test(line)) {
      inAll = line.trim() === '/*';
      continue;
    }
    if (!inAll) continue;
    const i = line.indexOf(':');
    result[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return result;
};

const directives = (csp: string) =>
  new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values.join(' ')] as const;
    }),
  );

describe('画面（静的ファイル）の _headers', () => {
  const parsed = parseHeadersFile(headersFile);

  it('すべてのパスに、設定ファイルと同じヘッダを付ける', () => {
    expect(parsed).toEqual(pageSecurityHeaders);
  });

  it('CSP は、自サイトと Turnstile 以外のスクリプトを読み込ませない', () => {
    const d = directives(pageSecurityHeaders['Content-Security-Policy']);
    expect(d.get('default-src')).toBe("'none'");
    expect(d.get('script-src')).toBe("'self' https://challenges.cloudflare.com");
    expect(d.get('frame-src')).toBe('https://challenges.cloudflare.com');
    expect(d.get('connect-src')).toBe("'self'");
    expect(d.get('style-src')).toBe("'self'");
    expect(d.get('base-uri')).toBe("'none'");
    expect(d.get('frame-ancestors')).toBe("'none'");
    // インラインや動的なコードの実行を許す指定が混ざっていない
    expect(pageSecurityHeaders['Content-Security-Policy']).not.toMatch(/unsafe-|data:|\*/);
  });
});
