import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { retentionConfig } from '../src/config/retention';
import { runCleanup } from '../src/maintenance/cleanup';
import { createTestUser } from './helpers/db';

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 19, 18, 0, 0);

const exists = async (table: string, col: string, id: string) =>
  !!(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE ${col} = ?`).bind(id).first());

const count = async (sql: string, ...params: unknown[]) =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? 0;

describe('runCleanup', () => {
  it('保持期間を過ぎた行だけを消す', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser();
    const tag = crypto.randomUUID();
    const token = (name: string, expiresAt: number) =>
      env.DB.prepare(
        `INSERT INTO login_tokens (token_hash, email, expires_at, created_at) VALUES (?, 'x@example.com', ?, ?)`,
      ).bind(`${tag}-${name}`, expiresAt, expiresAt - 15 * 60_000);
    const session = (name: string, expiresAt: number, revokedAt: number | null) =>
      env.DB.prepare(`INSERT INTO sessions (id_hash, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?)`).bind(
        `${tag}-${name}`,
        user,
        NOW - 40 * DAY,
        expiresAt,
        revokedAt,
      );
    const grantIp = (name: string, createdAt: number) =>
      env.DB.prepare(`INSERT INTO signup_grant_ips (ip_hash, user_id, created_at) VALUES (?, ?, ?)`).bind(
        `${tag}-${name}`,
        user,
        createdAt,
      );
    await env.DB.batch([
      token('expired-2d', NOW - 2 * DAY),
      token('expired-12h', NOW - DAY / 2),
      token('valid', NOW + 60_000),
      session('expired-8d', NOW - 8 * DAY, null),
      session('expired-6d', NOW - 6 * DAY, null),
      session('revoked-8d', NOW + 20 * DAY, NOW - 8 * DAY),
      session('revoked-6d', NOW + 20 * DAY, NOW - 6 * DAY),
      session('active', NOW + 20 * DAY, null),
      grantIp('31d', NOW - 31 * DAY),
      grantIp('29d', NOW - 29 * DAY),
    ]);

    const result = await runCleanup(env.DB, NOW);

    expect(result).toEqual({ loginTokens: 1, sessions: 2, signupGrantIps: 1 });
    expect(await exists('login_tokens', 'token_hash', `${tag}-expired-2d`)).toBe(false);
    expect(await exists('login_tokens', 'token_hash', `${tag}-expired-12h`)).toBe(true);
    expect(await exists('login_tokens', 'token_hash', `${tag}-valid`)).toBe(true);
    expect(await exists('sessions', 'id_hash', `${tag}-expired-8d`)).toBe(false);
    expect(await exists('sessions', 'id_hash', `${tag}-revoked-8d`)).toBe(false);
    expect(await exists('sessions', 'id_hash', `${tag}-expired-6d`)).toBe(true);
    expect(await exists('sessions', 'id_hash', `${tag}-revoked-6d`)).toBe(true);
    expect(await exists('sessions', 'id_hash', `${tag}-active`)).toBe(true);
    expect(await exists('signup_grant_ips', 'ip_hash', `${tag}-31d`)).toBe(false);
    expect(await exists('signup_grant_ips', 'ip_hash', `${tag}-29d`)).toBe(true);
  });

  it('台帳・残高・会話の記録・決済の記録・ユーザ・日次の費用には触れない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser({ balance: 5 });
    const old = NOW - 400 * DAY;
    await env.DB.batch([
      env.DB.prepare(`UPDATE users SET created_at = ? WHERE id = ?`).bind(old, user),
      env.DB.prepare(`UPDATE credit_ledger SET created_at = ? WHERE user_id = ?`).bind(old, user),
      env.DB.prepare(
        `INSERT INTO daily_usage (day, cost_micro_usd, chats) VALUES ('2025-01-01', 1, 1) ON CONFLICT(day) DO NOTHING`,
      ),
    ]);
    const tables = ['users', 'credit_ledger', 'credit_balances', 'chat_requests', 'checkout_sessions', 'stripe_events', 'daily_usage'];
    const before = await Promise.all(tables.map((t) => count(`SELECT COUNT(*) AS n FROM ${t}`)));

    await runCleanup(env.DB, NOW);

    expect(await Promise.all(tables.map((t) => count(`SELECT COUNT(*) AS n FROM ${t}`)))).toEqual(before);
  });

  it('1回あたりの削除数に上限があり、残りは次の回で消える', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const user = await createTestUser();
    const cap = retentionConfig.batchSize * retentionConfig.maxBatchesPerTable;
    const extra = 500;
    const tag = crypto.randomUUID();
    await env.DB.prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?1)
       INSERT INTO signup_grant_ips (ip_hash, user_id, created_at) SELECT ?2 || i, ?3, ?4 FROM seq`,
    )
      .bind(cap + extra, tag, user, NOW - 31 * DAY)
      .run();
    const remaining = () => count(`SELECT COUNT(*) AS n FROM signup_grant_ips WHERE ip_hash LIKE ?`, `${tag}%`);

    expect((await runCleanup(env.DB, NOW)).signupGrantIps).toBe(cap);
    expect(await remaining()).toBe(extra);
    expect((await runCleanup(env.DB, NOW)).signupGrantIps).toBe(extra);
    expect(await remaining()).toBe(0);
  });
});
