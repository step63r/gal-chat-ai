import { budgetConfig } from '../config/budget';
import { llmPricing } from '../config/llm';
import type { Usage } from '../llm';

/**
 * 日次予算のキルスイッチ（CLAUDE.md 5.2）。
 * 会話のたびに推定費用を daily_usage に積み、今日（UTC）の合計が予算に達したら新しい会話を止める。
 * 判定のあとに走り出した会話の分だけ超えうるが、その幅は「同時に走る会話の数 × 1往復の最大の費用」に収まる。
 */

/** UTC の日付（YYYY-MM-DD） */
export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/**
 * 1往復の推定費用（マイクロドル）。Anthropic の input_tokens はキャッシュ分を含まないので、4種類を足し合わせる。
 * 使用量が分からないとき（途中の切断・上流のエラー）は、多めに見積もる側に倒して最大の費用を返す
 */
export const estimateCostMicroUsd = (usage: Usage | undefined): number => {
  if (!usage) return llmPricing.maxCostPerChatMicroUsd;
  const total =
    usage.inputTokens * llmPricing.inputPerMTok +
    usage.cacheCreationInputTokens * llmPricing.cacheWritePerMTok +
    usage.cacheReadInputTokens * llmPricing.cacheReadPerMTok +
    usage.outputTokens * llmPricing.outputPerMTok;
  return Math.ceil(total / 1_000_000);
};

export type PauseReason = 'manual' | 'budget';

/** 新しい会話を止めるべきなら、その理由を返す。止めなくてよければ null */
export const chatPauseReason = async (db: D1Database, now: number): Promise<PauseReason | null> => {
  const row = await db
    .prepare(
      `SELECT (SELECT value FROM system_flags WHERE key = 'chat_paused') AS paused,
              (SELECT cost_micro_usd FROM daily_usage WHERE day = ?) AS cost`,
    )
    .bind(utcDay(now))
    .first<{ paused: string | null; cost: number | null }>();
  if (row?.paused === '1') return 'manual';
  if ((row?.cost ?? 0) >= budgetConfig.dailyBudgetMicroUsd) return 'budget';
  return null;
};

/**
 * 今日の費用に足す。戻り値は「この加算で初めて予算に達したか」（予算超過のログを1回だけ出すため）
 */
export const recordUsage = async (db: D1Database, now: number, costMicroUsd: number): Promise<boolean> => {
  const row = await db
    .prepare(
      `INSERT INTO daily_usage (day, cost_micro_usd, chats) VALUES (?1, ?2, 1)
       ON CONFLICT(day) DO UPDATE SET cost_micro_usd = cost_micro_usd + ?2, chats = chats + 1
       RETURNING cost_micro_usd`,
    )
    .bind(utcDay(now), costMicroUsd)
    .first<{ cost_micro_usd: number }>();
  const after = row?.cost_micro_usd ?? 0;
  const budget = budgetConfig.dailyBudgetMicroUsd;
  return after >= budget && after - costMicroUsd < budget;
};
