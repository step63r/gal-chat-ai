export const authConfig = {
  loginTokenTtlMs: 15 * 60_000,
  // 延長しない（固定期限）。ログインのたびに新しいセッションを発行する
  sessionTtlMs: 30 * 24 * 60 * 60_000,
  // 同じメールアドレスへのログインリンク発行の上限（メール爆撃の防止）
  loginLinkLimit: { max: 3, windowMs: 15 * 60_000 },
  // 同じ IP からのログインリンク発行の上限（宛先を替えながらの大量発行の防止）
  loginLinkIpLimit: { max: 10, windowMs: 15 * 60_000 },
  // 同じ IP から無償配布を受けられるアカウント数。超えてもアカウントは作る（共有 IP の利用者を締め出さないため）
  signupGrantIpLimit: { max: 3, windowMs: 24 * 60 * 60_000 },
  emailMaxLength: 254,
} as const;
