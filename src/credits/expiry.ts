import { creditConfig } from '../config/credits';
import { randomToken } from '../lib/crypto';

/**
 * クレジットのロット（付与のまとまり）の期限と失効（docs/design/m9c-credit-expiry.md）。
 * 残高（credit_balances）＝ 台帳の合計 ＝ ロットの残りの合計、を常に保つ。
 */

const JST_OFFSET_MS = 9 * 60 * 60_000;

/**
 * 付与した時刻から、失効する時刻を求める。付与した日（日本時間）の lotValidityMonths か月後の同じ日付の 0:00（日本時間）。
 * 期間の数え方を確かめていないので、6か月を超えない側に倒している。同じ日付がない月は、その月の末日の翌日 0:00
 */
export const expiresAtFor = (grantedAt: number): number => {
  // UTC の各フィールドが日本時間の暦になるようにずらす
  const jst = new Date(grantedAt + JST_OFFSET_MS);
  const monthIndex = jst.getUTCMonth() + creditConfig.lotValidityMonths;
  const year = jst.getUTCFullYear() + Math.floor(monthIndex / 12);
  const month = monthIndex % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = jst.getUTCDate();
  const startOfDayJst = day <= lastDay ? Date.UTC(year, month, day) : Date.UTC(year, month, lastDay + 1);
  return startOfDayJst - JST_OFFSET_MS;
};

/** 画面に出す「この日まで使える」日付（日本時間、YYYY-MM-DD）。失効する時刻の直前の日 */
export const usableThrough = (expiresAt: number): string =>
  new Date(expiresAt - 1 + JST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * 1つのロットを失効させる文。期限を過ぎて残りがあるときだけ、残りを0にし、その量を台帳と残高から引く。
 * 失効は累計（expired_credits）で台帳の ref を作るので、失効後に返却で戻った分も、次の失効で別の行として記録される。
 * 同時に走っても、1文目でロットを更新できるのは一方だけで、後続の文は finalize_token が一致したときだけ動く
 */
const expireLotStatements = (db: D1Database, lotId: string, now: number): D1PreparedStatement[] => {
  const token = randomToken(16);
  return [
    // SQLite の UPDATE では、SET の右辺はすべて更新前の値で評価される（remaining は失効前の残り）
    db
      .prepare(
        `UPDATE credit_lots
            SET finalize_token = ?2, last_expired = remaining, expired_credits = expired_credits + remaining, remaining = 0
          WHERE id = ?1 AND expires_at <= ?3 AND remaining > 0`,
      )
      .bind(lotId, token, now),
    db
      .prepare(
        `INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at)
         SELECT user_id, -last_expired, 'expire', id || ':' || expired_credits, ?3
           FROM credit_lots WHERE id = ?1 AND finalize_token = ?2`,
      )
      .bind(lotId, token, now),
    db
      .prepare(
        `UPDATE credit_balances
            SET balance = balance - (SELECT last_expired FROM credit_lots WHERE id = ?1)
          WHERE user_id = (SELECT user_id FROM credit_lots WHERE id = ?1 AND finalize_token = ?2)`,
      )
      .bind(lotId, token),
  ];
};

const expireLots = async (db: D1Database, lotIds: string[], now: number): Promise<number> => {
  if (lotIds.length === 0) return 0;
  const results = await db.batch(lotIds.flatMap((id) => expireLotStatements(db, id, now)));
  // 各ロットの1文目（3文ごと）が、実際に失効させたかを表す
  return results.filter((r, i) => i % 3 === 0 && r.meta.changes === 1).length;
};

/** このユーザの、期限を過ぎたロットを失効させる。会話の予約と、残高の表示の前に呼ぶ */
export const expireLotsForUser = async (db: D1Database, userId: string, now: number): Promise<number> => {
  const { results } = await db
    .prepare(`SELECT id FROM credit_lots WHERE user_id = ? AND remaining > 0 AND expires_at <= ?`)
    .bind(userId, now)
    .all<{ id: string }>();
  return expireLots(
    db,
    results.map((r) => r.id),
    now,
  );
};

/** 全ユーザの、期限を過ぎたロットを失効させる（定期処理）。1回の上限を超えた分は翌日に回す */
export const expireDueLots = async (db: D1Database, now: number): Promise<number> => {
  const { results } = await db
    .prepare(`SELECT id FROM credit_lots WHERE remaining > 0 AND expires_at <= ? ORDER BY expires_at LIMIT ?`)
    .bind(now, creditConfig.expireLotsPerRun)
    .all<{ id: string }>();
  const n = await expireLots(
    db,
    results.map((r) => r.id),
    now,
  );
  console.log(JSON.stringify({ event: 'credit_expire_done', lots: n }));
  return n;
};

export interface LotSummary {
  remaining: number;
  /** この日まで使える（日本時間、YYYY-MM-DD） */
  usableThrough: string;
}

/** 期限内で残りのあるクレジットを、使える最後の日ごとにまとめて、期限の近い順に返す（画面の表示用） */
export const listUsableLots = async (db: D1Database, userId: string, now: number): Promise<LotSummary[]> => {
  const { results } = await db
    .prepare(
      `SELECT remaining, expires_at AS expiresAt FROM credit_lots
        WHERE user_id = ? AND remaining > 0 AND expires_at > ?
        ORDER BY expires_at, created_at, id`,
    )
    .bind(userId, now)
    .all<{ remaining: number; expiresAt: number }>();
  const lots: LotSummary[] = [];
  for (const r of results) {
    const date = usableThrough(r.expiresAt);
    const last = lots.at(-1);
    if (last?.usableThrough === date) last.remaining += r.remaining;
    else lots.push({ remaining: r.remaining, usableThrough: date });
  }
  return lots;
};

export const lotSum = async (db: D1Database, userId: string): Promise<number> => {
  const row = await db
    .prepare(`SELECT COALESCE(SUM(remaining), 0) AS s FROM credit_lots WHERE user_id = ?`)
    .bind(userId)
    .first<{ s: number }>();
  return row?.s ?? 0;
};
