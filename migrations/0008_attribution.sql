-- マイルストーン17：流入元の記録（docs/design/m17-attribution.md）
-- リンクは別のブラウザで開かれることがあるので、画面側ではなく、トークンに持たせて引き継ぐ。
-- 値は src/config/attribution.ts で検証済みのもの。NULL は、直接の訪問か不明
ALTER TABLE login_tokens ADD COLUMN source TEXT;
ALTER TABLE login_tokens ADD COLUMN campaign TEXT;

-- アカウントを作ったときの流入元。集計だけに使う（URL の値は書き換えられるので、判定には使わない）
ALTER TABLE users ADD COLUMN signup_source TEXT;
ALTER TABLE users ADD COLUMN signup_campaign TEXT;
