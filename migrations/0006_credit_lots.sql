-- マイルストーン9c：クレジットの有効期限（docs/design/m9c-credit-expiry.md）
-- 時刻はすべて UNIX エポックからのミリ秒（INTEGER）

-- credit_ledger を作り直すときに、外部キーの検査をトランザクションの終わりまで遅らせる（D1 の推奨手順）
PRAGMA defer_foreign_keys = true;

-- 付与のまとまり（ロット）ごとの期限と残り。残りの合計は、常に credit_balances.balance と一致させる
CREATE TABLE credit_lots (
  -- 付与ごとに決まる ID（'purchase:<checkout id>'、'signup:<user id>' など）。同じ付与で2つ作られないようにする
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id),
  source           TEXT NOT NULL CHECK (source IN ('signup_grant', 'purchase', 'admin_adjust', 'migration')),
  granted          INTEGER NOT NULL CHECK (granted > 0),
  -- 不足する減算は CHECK 違反になり、batch 全体が巻き戻る（credit_balances と同じ考え方）
  remaining        INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= granted),
  expires_at       INTEGER NOT NULL,
  -- 失効させた累計と、直近の失効で引いた量（同じ batch の後続の文が使う。checkout_sessions.revoked_credits と同じ考え方）
  expired_credits  INTEGER NOT NULL DEFAULT 0 CHECK (expired_credits >= 0),
  last_expired     INTEGER NOT NULL DEFAULT 0 CHECK (last_expired >= 0),
  finalize_token   TEXT,
  created_at       INTEGER NOT NULL
);
CREATE INDEX credit_lots_user_expires ON credit_lots(user_id, expires_at);
CREATE INDEX credit_lots_due ON credit_lots(expires_at) WHERE remaining > 0;

-- どのロットから引いたか（返却のときに同じロットへ戻すため）。管理者の会話（0クレジット）は NULL
ALTER TABLE chat_requests ADD COLUMN lot_id TEXT;

-- credit_ledger の reason に expire を足す。SQLite では CHECK 制約を ALTER で変えられないので作り直す（0002 と同じ手順）
CREATE TABLE credit_ledger_new (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('signup_grant', 'chat_reserve', 'chat_refund', 'purchase', 'purchase_revoke', 'admin_adjust', 'expire')),
  ref           TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (reason, ref)
);
INSERT INTO credit_ledger_new (id, user_id, delta, reason, ref, created_at)
  SELECT id, user_id, delta, reason, ref, created_at FROM credit_ledger;
DROP TABLE credit_ledger;
ALTER TABLE credit_ledger_new RENAME TO credit_ledger;
CREATE INDEX credit_ledger_user ON credit_ledger(user_id);

-- 既存の残高（ローカル・テスト環境のみ。本番のデータはない）を、ひとまとまりのロットにする（設計 0章 #5）。
-- 台帳には書かない（残高と台帳は既に一致していて、ロットはその内訳にすぎないため）。
-- SQL では日本時間の暦の計算が難しいので、期限は実行時刻 + 183日で近似する（テストのデータにしか効かない）
INSERT INTO credit_lots (id, user_id, source, granted, remaining, expires_at, created_at)
  SELECT 'migration:' || user_id, user_id, 'migration', balance, balance,
         CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) + 183 * 86400000,
         CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    FROM credit_balances WHERE balance > 0;
