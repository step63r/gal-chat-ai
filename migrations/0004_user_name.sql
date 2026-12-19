-- マイルストーン8：ユーザが設定できる呼び名（CLAUDE.md 2.2）
-- NULL は既定の呼び名（src/config/llm.ts の personaConfig.defaultUserName）。
-- 文字種の検証はアプリ側（src/chat/prompt.ts の isValidUserName）で行い、DB では長さだけを二重に守る
ALTER TABLE users ADD COLUMN user_name TEXT CHECK (user_name IS NULL OR length(user_name) BETWEEN 1 AND 10);
