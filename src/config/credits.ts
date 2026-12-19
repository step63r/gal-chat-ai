export const creditConfig = {
  // 登録時の無償配布。1往復1クレジットで約10往復分
  signupGrant: 10,
  costPerChat: 1,
  // 予約の有効期限。LLM のタイムアウト（30秒）×（リトライ1回＋1）に余裕を足した値。
  // これを過ぎた予約は、Worker が途中で落ちたものとみなして返却する
  leaseMs: 90_000,
} as const;
