import { parseAttribution } from '../config/attribution';
import type { FunnelStep } from '../config/funnel';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const jstDay = (now: number): string => new Date(now + JST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * 日別の件数を1つ増やす。件数は誰でも水増しできるので、傾向を見ることだけに使い、判定には使わない。
 * 集計の失敗でログインなどを止めないよう、例外は外に出さない
 */
export const recordFunnel = async (db: D1Database, step: FunnelStep, source: unknown, now: number): Promise<void> => {
  try {
    await db
      .prepare(
        `INSERT INTO funnel_daily (day, source, step, count) VALUES (?1, ?2, ?3, 1)
         ON CONFLICT (day, source, step) DO UPDATE SET count = count + 1`,
      )
      .bind(jstDay(now), parseAttribution({ source }).source ?? 'none', step)
      .run();
  } catch {
    console.error(JSON.stringify({ event: 'funnel_record_failed', step }));
  }
};
