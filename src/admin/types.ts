// 管理画面の API の応答の形。画面からも型として読むので、Workers の型は使わない

export interface AdminStatus {
  pauseReason: 'manual' | 'budget' | null;
  /** UTC の今日（日本時間 9:00 から）の推定費用。管理者の会話も含む */
  costTodayMicroUsd: number;
  dailyBudgetMicroUsd: number;
  balanceMismatches: number;
  staleCheckouts: number;
  unrecoveredCheckouts: number;
}

export interface AdminRefund {
  reason: string;
  count: number;
}

export interface AdminCohort {
  source: string;
  campaign: string;
  signups: number;
  chatted: number;
  /** adminConfig.chattedThreshold 往復以上 */
  chattedMany: number;
  returned: number;
  buyers: number;
  revenueYen: number;
}

export interface AdminFunnel {
  source: string;
  lpView: number;
  demoStart: number;
  demoFinish: number;
  loginView: number;
  linkRequested: number;
  linkOpened: number;
}

export interface AdminDay {
  day: string;
  lpView: number;
  signups: number;
  chatUsers: number;
  chats: number;
  revenueYen: number;
}

export interface AdminSummary {
  generatedAt: number;
  days: number;
  status: AdminStatus;
  /** 直近24時間に返却した会話 */
  refunds: AdminRefund[];
  cohorts: AdminCohort[];
  funnel: AdminFunnel[];
  daily: AdminDay[];
}

export interface AdminUser {
  /** ユーザ ID の先頭8文字 */
  id: string;
  createdAt: number;
  source: string;
  campaign: string;
  chats: number;
  chatDays: number;
  lastChatAt: number | null;
  balance: number;
  paidYen: number;
  suspended: boolean;
  purchaseBlocked: boolean;
}

export interface AdminUsers {
  users: AdminUser[];
  hasMore: boolean;
}
