-- 時刻はすべて UNIX エポックからのミリ秒（INTEGER）

-- role の変更は SQL（wrangler d1 execute）でのみ行い、変更用の API は作らない
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at    INTEGER NOT NULL
);

-- Google OAuth などを後から足せるよう、認証手段を users から分ける
CREATE TABLE auth_identities (
  provider      TEXT NOT NULL CHECK (provider IN ('email')),
  subject       TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);

-- マジックリンクのトークン。平文は保存せず SHA-256 だけを持つ
CREATE TABLE login_tokens (
  token_hash    TEXT PRIMARY KEY,
  email         TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX login_tokens_email_created ON login_tokens(email, created_at);

-- Cookie の値の SHA-256 だけを持つ（DB が漏れてもセッションを乗っ取れない）
CREATE TABLE sessions (
  id_hash       TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);

-- 台帳から再計算できる集計値。残高不足の減算は CHECK 違反になり、batch 全体がロールバックされる
-- （D1 では一致しない UPDATE はエラーにならないため、WHERE balance >= ? では batch を止められない）
CREATE TABLE credit_balances (
  user_id       TEXT PRIMARY KEY REFERENCES users(id),
  balance       INTEGER NOT NULL CHECK (balance >= 0)
);

-- 追記専用。UPDATE / DELETE はしない
CREATE TABLE credit_ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('signup_grant', 'chat_reserve', 'chat_refund', 'purchase', 'admin_adjust')),
  ref           TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (reason, ref)
);
CREATE INDEX credit_ledger_user ON credit_ledger(user_id);

-- 冪等キーと「同時実行1つまで」のロックを兼ねる。会話の本文は保存しない
CREATE TABLE chat_requests (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN ('reserved', 'completed', 'refunded')),
  charged          INTEGER NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  -- 確定・返却を行った試行ごとのランダム値。後続の文を「この試行で状態を変えたときだけ」実行させるために使う
  finalize_token   TEXT,
  stop_reason      TEXT,
  input_tokens     INTEGER,
  output_tokens    INTEGER,
  created_at       INTEGER NOT NULL,
  finished_at      INTEGER
);
CREATE UNIQUE INDEX chat_requests_one_inflight ON chat_requests(user_id) WHERE status = 'reserved';
CREATE INDEX chat_requests_user_created ON chat_requests(user_id, created_at);
