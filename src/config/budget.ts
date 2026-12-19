export const budgetConfig = {
  // アプリ全体の1日（UTC）あたりの推定費用の上限。超えたら管理者も含めて新しい会話を止める（CLAUDE.md 5.2）。
  // Anthropic のコンソールの月の上限と通知は、二重の安全装置としてユーザが別に設定している
  dailyBudgetMicroUsd: 1_000_000,
  // ユーザごとの会話の上限（管理者は対象外）。期間は暦日ではなく直近の時間で数える
  chatLimit: { perMinute: 10, perDay: 200 },
} as const;
