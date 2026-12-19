-- マイルストーン6：不正対策（日次予算のキルスイッチ、IP ごとの上限）
-- 時刻はすべて UNIX エポックからのミリ秒（INTEGER）

-- 日付（UTC、YYYY-MM-DD）ごとの推定費用。D1 の日次上限と Anthropic の請求の区切りに合わせて UTC で区切る
CREATE TABLE daily_usage (
  day             TEXT PRIMARY KEY,
  cost_micro_usd  INTEGER NOT NULL DEFAULT 0,
  chats           INTEGER NOT NULL DEFAULT 0
);

-- 運用のためのフラグ。chat_paused = '1' で、デプロイせずに新しい会話を止める（wrangler d1 execute で変更する）
CREATE TABLE system_flags (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- ログインリンクの IP ごとの上限に使う。生の IP は保存せず、鍵つきのハッシュだけを持つ
ALTER TABLE login_tokens ADD COLUMN ip_hash TEXT;
CREATE INDEX login_tokens_ip_created ON login_tokens(ip_hash, created_at);

-- 無償配布を受けたアカウントの IP（24時間に3件までの判定用）。30日で定期削除する
CREATE TABLE signup_grant_ips (
  ip_hash     TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL
);
CREATE INDEX signup_grant_ips_ip_created ON signup_grant_ips(ip_hash, created_at);
CREATE INDEX signup_grant_ips_created ON signup_grant_ips(created_at);
