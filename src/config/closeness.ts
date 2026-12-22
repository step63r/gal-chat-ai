// 親密度のレベル（Issue #12）。レベルはサーバだけが決め、下がらない。課金やクレジットとは結びつけない。
// 日数または往復数の、どちらかを満たせばそのレベルになる
export const closenessThresholds = [
  { level: 2, days: 3, chats: 30 },
  { level: 3, days: 7, chats: 100 },
  { level: 4, days: 20, chats: 300 },
] as const;

export const MIN_CLOSENESS_LEVEL = 1;
export const MAX_CLOSENESS_LEVEL = 4;

// 日数の区切りは日本時間の0:00。日本向けのサービスで夏時間もないので、固定の時差で計算する
export const CLOSENESS_DAY_OFFSET_MS = 9 * 60 * 60_000;
