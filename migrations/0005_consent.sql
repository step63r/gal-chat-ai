-- マイルストーン9b：利用規約・プライバシーポリシーへの同意と、18歳以上であることの確認（docs/design/m9-launch.md 2章）
-- 同意はログインリンクを発行するときに受け取り、リンクを開いた（本人確認が済んだ）ときにユーザへ記録する。
-- 発行時点では本人のアドレスか分からないので、users には書かずに login_tokens に持っておく。
-- 古いトークン（この列ができる前のもの）は NULL。NULL のトークンではログインさせない（同意が記録できないため）
ALTER TABLE login_tokens ADD COLUMN terms_version TEXT;

-- 最後に同意した規約の版と日時。規約を改定したら、次のログインで新しい版への同意が記録される
ALTER TABLE users ADD COLUMN terms_version TEXT;
ALTER TABLE users ADD COLUMN terms_agreed_at INTEGER;
-- 18歳以上であることを最後に確認した日時（自己申告。民法21条の「詐術」の判断材料として残す）
ALTER TABLE users ADD COLUMN age_confirmed_at INTEGER;
