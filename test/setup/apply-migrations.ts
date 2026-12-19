import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// テストファイルごとに D1 が分離されるので、各ファイルの開始時に適用する（適用済みなら何もしない）
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
