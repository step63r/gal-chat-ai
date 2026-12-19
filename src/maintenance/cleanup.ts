import { retentionConfig } from '../config/retention';

export interface CleanupResult {
  loginTokens: number;
  sessions: number;
  signupGrantIps: number;
}

/**
 * 1回の DELETE を batchSize 件に区切って、消し終わるか回数の上限に達するまで繰り返す。
 * 残った分は翌日に消える。DELETE ... LIMIT は SQLite のビルドによっては使えないので、rowid で絞る
 */
const deleteInBatches = async (db: D1Database, table: string, where: string, params: unknown[]): Promise<number> => {
  const { batchSize, maxBatchesPerTable } = retentionConfig;
  let total = 0;
  for (let i = 0; i < maxBatchesPerTable; i++) {
    const res = await db
      .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ?)`)
      .bind(...params, batchSize)
      .run();
    total += res.meta.changes;
    if (res.meta.changes < batchSize) break;
  }
  return total;
};

/** 保持期間を過ぎた、認証と不正対策の一時的な記録を消す */
export const runCleanup = async (db: D1Database, now: number): Promise<CleanupResult> => {
  const r = retentionConfig;
  const result: CleanupResult = {
    loginTokens: await deleteInBatches(db, 'login_tokens', 'expires_at < ?', [now - r.loginTokensAfterExpiryMs]),
    sessions: await deleteInBatches(db, 'sessions', 'expires_at < ?1 OR revoked_at < ?1', [now - r.sessionsAfterEndMs]),
    signupGrantIps: await deleteInBatches(db, 'signup_grant_ips', 'created_at < ?', [now - r.signupGrantIpsMs]),
  };
  console.log(JSON.stringify({ event: 'cleanup_done', ...result }));
  return result;
};
