import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { jstDay } from '../src/funnel/record';
import {
  CONSENT,
  TURNSTILE_OK,
  createAuthTestApp,
  postJson,
  requestLoginToken,
  testEnv,
  uniqueEmail,
} from './helpers/auth';

const app = createAuthTestApp();

const rows = async () =>
  (await env.DB.prepare(`SELECT day, source, step, count FROM funnel_daily ORDER BY source, step`).all()).results;

beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM funnel_daily`).run();
});

describe('POST /api/funnel', () => {
  it('日本時間の日付と流入元ごとに足していく', async () => {
    for (const source of ['tiktok', 'tiktok', null]) {
      expect((await postJson(app, '/api/funnel', { step: 'lp_view', source })).status).toBe(204);
    }
    const day = jstDay(Date.now());
    expect(await rows()).toEqual([
      { day, source: 'none', step: 'lp_view', count: 1 },
      { day, source: 'tiktok', step: 'lp_view', count: 2 },
    ]);
  });

  it('日付は日本時間で区切る', () => {
    expect(jstDay(Date.parse('2026-12-31T14:59:59Z'))).toBe('2026-12-31');
    expect(jstDay(Date.parse('2026-12-31T15:00:00Z'))).toBe('2027-01-01');
  });

  it.each(['link_requested', 'link_opened', 'purchase', '', 1, null, undefined])(
    '受け付けない step（%s）は拒否して、何も記録しない',
    async (step) => {
      expect((await postJson(app, '/api/funnel', { step })).status).toBe(400);
      expect(await rows()).toEqual([]);
    },
  );

  it('一覧にない source は、元の値を残さず other にする', async () => {
    await postJson(app, '/api/funnel', { step: 'demo_start', source: 'someone@example.com' });
    expect(await rows()).toMatchObject([{ source: 'other', count: 1 }]);
  });

  it('他サイトからの送信は拒否する', async () => {
    const res = await postJson(app, '/api/funnel', { step: 'lp_view' }, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(await rows()).toEqual([]);
  });
});

describe('サーバで数える step', () => {
  it('リンクの送信とログインを、トークンの流入元で数える', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const email = uniqueEmail();
    await postJson(app, '/api/auth/login-link', {
      email,
      turnstileToken: TURNSTILE_OK,
      ...CONSENT,
      attribution: { source: 'x' },
    });
    const token = /#token=([\w-]+)/.exec(log.mock.calls.map((c) => String(c[0])).join('\n'))?.[1];
    log.mockRestore();
    // 別のブラウザで開くことがあるので、開く側は流入元を送らない
    expect((await postJson(app, '/api/auth/verify', { token })).status).toBe(200);
    expect(await rows()).toMatchObject([
      { source: 'x', step: 'link_opened', count: 1 },
      { source: 'x', step: 'link_requested', count: 1 },
    ]);
  });

  it('記録に失敗しても、リンクの送信とログインは成功する', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = {
      ...testEnv,
      DB: new Proxy(testEnv.DB, {
        get: (db, key) => {
          if (key === 'prepare') {
            return (sql: string) => {
              if (sql.includes('funnel_daily')) throw new Error('down');
              return db.prepare(sql);
            };
          }
          const value = Reflect.get(db, key) as unknown;
          return typeof value === 'function' ? value.bind(db) : value;
        },
      }),
    };
    const email = uniqueEmail();
    const token = await requestLoginToken(app, email);
    expect((await postJson(app, '/api/auth/verify', { token }, {}, broken)).status).toBe(200);
    const issued = await postJson(
      app,
      '/api/auth/login-link',
      { email: uniqueEmail(), turnstileToken: TURNSTILE_OK, ...CONSENT },
      {},
      broken,
    );
    expect(issued.status).toBe(200);
    expect(error.mock.calls.filter((c) => String(c[0]).includes('funnel_record_failed'))).toHaveLength(2);
    error.mockRestore();
  });
});
