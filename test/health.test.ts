import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('/api/health', () => {
  it('200 と status: ok を返す', async () => {
    const res = await exports.default.fetch('http://example.com/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('未定義の API', () => {
  it('アセットにフォールバックせず JSON の 404 を返す', async () => {
    const res = await exports.default.fetch('http://example.com/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
