-- 親密度（Issue #12、docs/design/m12-closeness.md）。会話の内容は保存しない
CREATE TABLE user_closeness (
  user_id        TEXT PRIMARY KEY REFERENCES users(id),
  chat_days      INTEGER NOT NULL CHECK (chat_days >= 0),
  chat_count     INTEGER NOT NULL CHECK (chat_count >= 0),
  -- 最後に会話した日本時間の日付（エポックからの日数）
  last_chat_day  INTEGER NOT NULL,
  -- 到達したレベル。下げない
  level          INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 4)
);

-- 既存のユーザの初期値を、正常に終わった往復の記録から算出する。
-- level は 1 のままにして、読み出すときにカウンタから計算する（閾値を SQL に重複して書かないため）
INSERT INTO user_closeness (user_id, chat_days, chat_count, last_chat_day)
  SELECT user_id,
         COUNT(DISTINCT (COALESCE(finished_at, created_at) + 32400000) / 86400000),
         COUNT(*),
         MAX((COALESCE(finished_at, created_at) + 32400000) / 86400000)
    FROM chat_requests
   WHERE status = 'completed' AND stop_reason IN ('end', 'max_tokens', 'other')
   GROUP BY user_id;
