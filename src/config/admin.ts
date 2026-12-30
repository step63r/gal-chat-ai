// 管理画面の集計の設定（docs/design/m20-admin.md）。サーバと画面の両方から読むので、Workers の API は使わない

export const adminConfig = {
  /** 期間の選択肢（日数）。API はこれ以外を受けない */
  dayOptions: [7, 14, 30],
  defaultDays: 14,
  /** この往復数以上を「よく話した人」として数える（次の改善を決める目安） */
  chattedThreshold: 5,
  /** 今日の費用が日次予算のこの割合に達したら、画面で知らせる */
  budgetWarnRatio: 0.8,
  /** 決済画面の期限（35分）を過ぎても閉じていなければ、Webhook の不達を疑う */
  staleCheckoutMs: 2 * 60 * 60_000,
  usersPageSize: 50,
} as const;
