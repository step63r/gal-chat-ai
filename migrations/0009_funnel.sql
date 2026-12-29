-- どこで離れたかの日別の件数（docs/design/m19-demo.md）。
-- 個人を特定しないため、ユーザ ID、IP、Cookie、会話の内容は持たない
CREATE TABLE funnel_daily (
  day    TEXT NOT NULL, -- 日本時間の日付（YYYY-MM-DD）
  source TEXT NOT NULL, -- src/config/attribution.ts の値、other、流入元がなければ none
  step   TEXT NOT NULL,
  count  INTEGER NOT NULL,
  PRIMARY KEY (day, source, step)
);
