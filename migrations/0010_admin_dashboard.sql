-- 運営者のテスト用アカウント。管理画面の集計から除くためだけに使い、権限や課金の判定には使わない
ALTER TABLE users ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0, 1));
