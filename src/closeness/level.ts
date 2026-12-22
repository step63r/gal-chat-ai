import {
  CLOSENESS_DAY_OFFSET_MS,
  MAX_CLOSENESS_LEVEL,
  MIN_CLOSENESS_LEVEL,
  closenessThresholds,
} from '../config/closeness';

/** 日本時間の日付を、エポックからの日数で表す */
export const closenessDay = (now: number): number => Math.floor((now + CLOSENESS_DAY_OFFSET_MS) / 86_400_000);

export const levelFor = (days: number, chats: number): number =>
  closenessThresholds.reduce<number>(
    (level, t) => (days >= t.days || chats >= t.chats ? Math.max(level, t.level) : level),
    MIN_CLOSENESS_LEVEL,
  );

/** プロンプトに差し込む値の最後の防御。1〜4の整数でなければ、すべて 1 にする */
export const normalizeLevel = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_CLOSENESS_LEVEL && value <= MAX_CLOSENESS_LEVEL
    ? value
    : MIN_CLOSENESS_LEVEL;

export const getClosenessLevel = async (db: D1Database, userId: string): Promise<number> => {
  const row = await db
    .prepare(`SELECT chat_days AS days, chat_count AS chats, level FROM user_closeness WHERE user_id = ?`)
    .bind(userId)
    .first<{ days: number; chats: number; level: number }>();
  if (!row) return MIN_CLOSENESS_LEVEL;
  // 保存した到達レベルとの大きい方を採り、閾値を後から上げても下がらないようにする。
  // カウンタからも計算するのは、移行で作った行（level は 1）や、閾値を下げた場合のため
  return Math.max(normalizeLevel(row.level), levelFor(row.days, row.chats));
};

/**
 * 会話1往復を数える文。予約を確定する UPDATE と同じ batch で、その後ろに並べる。
 * finalize_token が一致するとき（この試行が確定させたとき）だけ動くので、再送や競合で二重に数えない
 */
export const countChatStatements = (db: D1Database, requestId: string, token: string, now: number) => {
  const whens = [...closenessThresholds]
    .sort((a, b) => b.level - a.level)
    .map((t) => `WHEN chat_days >= ${Number(t.days)} OR chat_count >= ${Number(t.chats)} THEN ${Number(t.level)}`)
    .join(' ');
  return [
    db
      .prepare(
        `INSERT INTO user_closeness (user_id, chat_days, chat_count, last_chat_day)
         SELECT user_id, 1, 1, ?3 FROM chat_requests WHERE id = ?1 AND finalize_token = ?2
         ON CONFLICT (user_id) DO UPDATE SET
           chat_count = chat_count + 1,
           chat_days = chat_days + (excluded.last_chat_day > last_chat_day),
           last_chat_day = MAX(last_chat_day, excluded.last_chat_day)`,
      )
      .bind(requestId, token, closenessDay(now)),
    db
      .prepare(
        `UPDATE user_closeness SET level = MAX(level, CASE ${whens} ELSE ${MIN_CLOSENESS_LEVEL} END)
          WHERE user_id = (SELECT user_id FROM chat_requests WHERE id = ?1 AND finalize_token = ?2)`,
      )
      .bind(requestId, token),
  ];
};
