-- マイルストーン5：Stripe によるクレジット購入
-- 時刻はすべて UNIX エポックからのミリ秒（INTEGER）

-- credit_ledger を作り直すときに、外部キーの検査をトランザクションの終わりまで遅らせる（D1 の推奨手順）
PRAGMA defer_foreign_keys = true;

-- Checkout セッション。主キーはクライアントの冪等キー（requestId）。
-- Stripe を呼ぶ前にこの行を作るので、「Stripe 側にだけセッションがあり、決済されても付与できない」状態が生まれない。
-- 付与するクレジット数と金額は、作成時のサーバの設定値を正とする（Stripe から届いた値は照合にだけ使う）
CREATE TABLE checkout_sessions (
  id                  TEXT PRIMARY KEY,
  stripe_session_id   TEXT UNIQUE,
  user_id             TEXT NOT NULL REFERENCES users(id),
  pack_id             TEXT NOT NULL,
  credits             INTEGER NOT NULL CHECK (credits > 0),
  amount              INTEGER NOT NULL CHECK (amount > 0),
  currency            TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('pending', 'open', 'paid', 'expired')),
  payment_intent      TEXT,
  -- 付与・差し引きを行った試行ごとのランダム値。後続の文を「この試行で状態を変えたときだけ」実行させるために使う
  finalize_token      TEXT,
  -- 返金・チャージバックで差し引くべき累計（取り戻せなかった分を含む）
  revoked_credits     INTEGER NOT NULL DEFAULT 0 CHECK (revoked_credits >= 0),
  -- 直近の差し引きで、実際に残高から引いた量。同じ batch の後続の文がこの値を使う
  last_revoked        INTEGER NOT NULL DEFAULT 0 CHECK (last_revoked >= 0),
  -- 残高が足りずに取り戻せなかった累計
  unrecovered_credits INTEGER NOT NULL DEFAULT 0 CHECK (unrecovered_credits >= 0),
  created_at          INTEGER NOT NULL,
  paid_at             INTEGER
);
CREATE INDEX checkout_sessions_user_created ON checkout_sessions(user_id, created_at);
CREATE INDEX checkout_sessions_payment_intent ON checkout_sessions(payment_intent);

-- 受け取った Webhook イベント（監査用）。本文は保存しない
CREATE TABLE stripe_events (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  received_at   INTEGER NOT NULL
);

-- チャージバックを受けたユーザの購入を止める。会話やログインは止めない
ALTER TABLE users ADD COLUMN purchase_blocked_at INTEGER;

-- credit_ledger の reason に purchase_revoke を足す。SQLite では CHECK 制約を ALTER で変えられないので作り直す。
-- このテーブルを参照する外部キーはなく、ON DELETE CASCADE もないので、DROP で他の行は消えない
CREATE TABLE credit_ledger_new (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('signup_grant', 'chat_reserve', 'chat_refund', 'purchase', 'purchase_revoke', 'admin_adjust')),
  ref           TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (reason, ref)
);
INSERT INTO credit_ledger_new (id, user_id, delta, reason, ref, created_at)
  SELECT id, user_id, delta, reason, ref, created_at FROM credit_ledger;
DROP TABLE credit_ledger;
ALTER TABLE credit_ledger_new RENAME TO credit_ledger;
CREATE INDEX credit_ledger_user ON credit_ledger(user_id);
