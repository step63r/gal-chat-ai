import { env } from 'cloudflare:workers';

/**
 * テスト用のユーザを作る。D1 はテストファイル単位でしか分離されないので、
 * テストごとに一意な ID とメールアドレスを使って、テスト同士が干渉しないようにする。
 * 本番コードの登録処理（4b）を通さず、残高を直接与える（台帳にも同じ額を記録して不変条件を保つ）。
 */
export const createTestUser = async (opts: { balance?: number; role?: 'user' | 'admin' } = {}) => {
  const id = crypto.randomUUID();
  const now = Date.now();
  const balance = opts.balance ?? 0;
  const stmts = [
    env.DB.prepare(`INSERT INTO users (id, email, role, created_at) VALUES (?, ?, ?, ?)`).bind(
      id,
      `${id}@example.com`,
      opts.role ?? 'user',
      now,
    ),
    env.DB.prepare(`INSERT INTO credit_balances (user_id, balance) VALUES (?, ?)`).bind(id, balance),
  ];
  if (balance > 0) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, 'admin_adjust', ?, ?)`,
      ).bind(id, balance, `test-${id}`, now),
    );
  }
  await env.DB.batch(stmts);
  return id;
};
