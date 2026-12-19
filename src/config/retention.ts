const DAY = 24 * 60 * 60_000;

/** 定期削除（毎日 UTC 18:00）の保持期間。台帳・会話の記録・決済の記録は対象にしない */
export const retentionConfig = {
  // 期限切れから少し残すのは、ログインできないという問い合わせの調査に使うため
  loginTokensAfterExpiryMs: 1 * DAY,
  sessionsAfterEndMs: 7 * DAY,
  // 無償配布の上限の判定に使うのは直近24時間だけ。30日はプライバシーポリシーに書く保存期間
  signupGrantIpsMs: 30 * DAY,
  // D1 の1回の呼び出しで発行できる文の数（Free プランで50）に収める。1回 3表 × 最大10回 = 30文
  batchSize: 1000,
  maxBatchesPerTable: 10,
} as const;
