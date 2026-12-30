import { chatPauseReason, utcDay } from '../budget/usage';
import { adminConfig } from '../config/admin';
import { budgetConfig } from '../config/budget';
import { jstDay } from '../funnel/record';
import type { AdminCohort, AdminDay, AdminFunnel, AdminRefund, AdminSummary, AdminUsers, AdminUser } from './types';

// 管理画面の集計（docs/design/m20-admin.md）。読むだけで、書き込まない。
// 応答に個人情報を含めないよう、SELECT * を使わず、列を1つずつ書く

const DAY_MS = 24 * 60 * 60_000;

const STATUS_SQL = `
SELECT
  COALESCE((SELECT cost_micro_usd FROM daily_usage WHERE day = ?1), 0) AS costTodayMicroUsd,
  (SELECT COUNT(*) FROM credit_balances b
    WHERE b.balance <> COALESCE((SELECT SUM(l.delta) FROM credit_ledger l WHERE l.user_id = b.user_id), 0)
       OR b.balance <> COALESCE((SELECT SUM(t.remaining) FROM credit_lots t WHERE t.user_id = b.user_id), 0)) AS balanceMismatches,
  (SELECT COUNT(*) FROM checkout_sessions WHERE status = 'open' AND created_at < ?2) AS staleCheckouts,
  (SELECT COUNT(*) FROM checkout_sessions WHERE unrecovered_credits > 0) AS unrecoveredCheckouts`;

const REFUNDS_SQL = `
SELECT COALESCE(stop_reason, 'unknown') AS reason, COUNT(*) AS count
  FROM chat_requests
 WHERE status = 'refunded' AND created_at > ?1
 GROUP BY 1 ORDER BY count DESC, reason`;

// 期間中に登録した人を、登録から今までの行動で数える。
// 会話と決済は、結合で行が増えないよう、ユーザごとにまとめてから結合する
const COHORTS_SQL = `
WITH target AS (
  SELECT id, COALESCE(signup_source, 'none') AS source, COALESCE(signup_campaign, '') AS campaign
    FROM users
   WHERE role <> 'admin' AND is_test = 0 AND created_at >= ?1
), chat AS (
  SELECT user_id, COUNT(*) AS chats, COUNT(DISTINCT (created_at + 32400000) / 86400000) AS chat_days
    FROM chat_requests
   WHERE status = 'completed' AND user_id IN (SELECT id FROM target)
   GROUP BY user_id
), pay AS (
  SELECT user_id, SUM(amount) AS yen
    FROM checkout_sessions
   WHERE status = 'paid' AND user_id IN (SELECT id FROM target)
   GROUP BY user_id
)
SELECT t.source, t.campaign,
       COUNT(*) AS signups,
       COUNT(chat.user_id) AS chatted,
       SUM(COALESCE(chat.chats, 0) >= ?2) AS chattedMany,
       SUM(COALESCE(chat.chat_days, 0) >= 2) AS returned,
       COUNT(pay.user_id) AS buyers,
       COALESCE(SUM(pay.yen), 0) AS revenueYen
  FROM target t
  LEFT JOIN chat ON chat.user_id = t.id
  LEFT JOIN pay ON pay.user_id = t.id
 GROUP BY t.source, t.campaign
 ORDER BY signups DESC, t.source, t.campaign`;

const FUNNEL_SQL = `
SELECT source,
       SUM(CASE step WHEN 'lp_view' THEN count ELSE 0 END) AS lpView,
       SUM(CASE step WHEN 'demo_start' THEN count ELSE 0 END) AS demoStart,
       SUM(CASE step WHEN 'demo_finish' THEN count ELSE 0 END) AS demoFinish,
       SUM(CASE step WHEN 'login_view' THEN count ELSE 0 END) AS loginView,
       SUM(CASE step WHEN 'link_requested' THEN count ELSE 0 END) AS linkRequested,
       SUM(CASE step WHEN 'link_opened' THEN count ELSE 0 END) AS linkOpened
  FROM funnel_daily
 WHERE day >= ?1
 GROUP BY source
 ORDER BY lpView DESC, source`;

const DAILY_SQL = `
WITH u AS (SELECT id FROM users WHERE role <> 'admin' AND is_test = 0),
events AS (
  SELECT day, count AS lp_view, 0 AS signups, NULL AS chat_user, 0 AS chats, 0 AS yen
    FROM funnel_daily WHERE step = 'lp_view' AND day >= ?2
  UNION ALL
  SELECT date(created_at / 1000 + 32400, 'unixepoch'), 0, 1, NULL, 0, 0
    FROM users WHERE id IN (SELECT id FROM u) AND created_at >= ?1
  UNION ALL
  SELECT date(created_at / 1000 + 32400, 'unixepoch'), 0, 0, user_id, 1, 0
    FROM chat_requests WHERE status = 'completed' AND created_at >= ?1 AND user_id IN (SELECT id FROM u)
  UNION ALL
  SELECT date(paid_at / 1000 + 32400, 'unixepoch'), 0, 0, NULL, 0, amount
    FROM checkout_sessions WHERE status = 'paid' AND paid_at >= ?1 AND user_id IN (SELECT id FROM u)
)
SELECT day, SUM(lp_view) AS lpView, SUM(signups) AS signups,
       COUNT(DISTINCT chat_user) AS chatUsers, SUM(chats) AS chats, SUM(yen) AS revenueYen
  FROM events GROUP BY day`;

const USERS_SQL = `
SELECT substr(u.id, 1, 8) AS id, u.created_at AS createdAt,
       COALESCE(u.signup_source, 'none') AS source, COALESCE(u.signup_campaign, '') AS campaign,
       (SELECT COUNT(*) FROM chat_requests r WHERE r.user_id = u.id AND r.status = 'completed') AS chats,
       (SELECT COUNT(DISTINCT (r.created_at + 32400000) / 86400000) FROM chat_requests r
         WHERE r.user_id = u.id AND r.status = 'completed') AS chatDays,
       (SELECT MAX(r.created_at) FROM chat_requests r WHERE r.user_id = u.id AND r.status = 'completed') AS lastChatAt,
       COALESCE((SELECT b.balance FROM credit_balances b WHERE b.user_id = u.id), 0) AS balance,
       COALESCE((SELECT SUM(s.amount) FROM checkout_sessions s WHERE s.user_id = u.id AND s.status = 'paid'), 0) AS paidYen,
       u.status = 'suspended' AS suspended, u.purchase_blocked_at IS NOT NULL AS purchaseBlocked
  FROM users u
 WHERE u.role <> 'admin' AND u.is_test = 0
 ORDER BY u.created_at DESC, u.id
 LIMIT ?1 OFFSET ?2`;

export const loadSummary = async (db: D1Database, days: number, now: number): Promise<AdminSummary> => {
  // 期間は、日本時間で今日を含む days 日
  const dayList = Array.from({ length: days }, (_, i) => jstDay(now - i * DAY_MS));
  const startDay = dayList[days - 1] as string;
  const startMs = Date.parse(`${startDay}T00:00:00+09:00`);

  const [results, pauseReason] = await Promise.all([
    db.batch([
      db.prepare(STATUS_SQL).bind(utcDay(now), now - adminConfig.staleCheckoutMs),
      db.prepare(REFUNDS_SQL).bind(now - DAY_MS),
      db.prepare(COHORTS_SQL).bind(startMs, adminConfig.chattedThreshold),
      db.prepare(FUNNEL_SQL).bind(startDay),
      db.prepare(DAILY_SQL).bind(startMs, startDay),
    ]),
    // 止まっているかの条件は、会話の処理と同じ関数で判定する（二重に書かない）
    chatPauseReason(db, now),
  ]);
  const [status, refunds, cohorts, funnel, daily] = results.map((r) => r.results) as [
    Omit<AdminSummary['status'], 'pauseReason' | 'dailyBudgetMicroUsd'>[],
    AdminRefund[],
    AdminCohort[],
    AdminFunnel[],
    AdminDay[],
  ];

  const byDay = new Map(daily.map((d) => [d.day, d]));
  return {
    generatedAt: now,
    days,
    status: {
      ...(status[0] as (typeof status)[number]),
      pauseReason,
      dailyBudgetMicroUsd: budgetConfig.dailyBudgetMicroUsd,
    },
    refunds,
    cohorts,
    funnel,
    daily: dayList.map(
      (day) => byDay.get(day) ?? { day, lpView: 0, signups: 0, chatUsers: 0, chats: 0, revenueYen: 0 },
    ),
  };
};

type UserRow = Omit<AdminUser, 'suspended' | 'purchaseBlocked'> & { suspended: number; purchaseBlocked: number };

export const loadUsers = async (db: D1Database, offset: number): Promise<AdminUsers> => {
  const size = adminConfig.usersPageSize;
  // 続きがあるかを知るために、1件多く読む
  const { results } = await db
    .prepare(USERS_SQL)
    .bind(size + 1, offset)
    .all<UserRow>();
  return {
    users: results
      .slice(0, size)
      .map((u) => ({ ...u, suspended: u.suspended === 1, purchaseBlocked: u.purchaseBlocked === 1 })),
    hasMore: results.length > size,
  };
};
