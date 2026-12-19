export const authConfig = {
  loginTokenTtlMs: 15 * 60_000,
  // 延長しない（固定期限）。ログインのたびに新しいセッションを発行する
  sessionTtlMs: 30 * 24 * 60 * 60_000,
  // 同じメールアドレスへのログインリンク発行の上限（メール爆撃の防止）。IP 単位の制限はマイルストーン6
  loginLinkLimit: { max: 3, windowMs: 15 * 60_000 },
  emailMaxLength: 254,
} as const;
