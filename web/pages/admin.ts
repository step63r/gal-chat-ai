import type { AdminSummary, AdminUser, AdminUsers } from '../../src/admin/types';
import { adminConfig } from '../../src/config/admin';
import { byId, link } from '../lib/dom';

// 管理画面（docs/design/m20-admin.md）。管理者かどうかは API の応答だけで決め、画面では判断しない。
// 流入元などの文字列は、必ず textContent で入れる

const status = byId('status');
const content = byId('content');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

// 閲覧する端末の時間帯にかかわらず、集計と同じ日本時間で出す
const jst = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', ...options });
const generatedDate = jst({ month: 'long', day: 'numeric' });
const clock = jst({ hour: '2-digit', minute: '2-digit' });
const shortDateTime = jst({ month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const count = (n: number) => n.toLocaleString('ja-JP');
const yen = (n: number) => `${count(n)}円`;
const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;
const sourceLabel = (source: string) => (source === 'none' ? '不明' : source === 'other' ? 'その他' : source);
/** YYYY-MM-DD を M月D日 にする */
const dayLabel = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;

interface Column<T> {
  label: string;
  value: (row: T) => string | Node;
  /** 右にそろえる列 */
  end?: boolean;
}

const tableRow = <T>(columns: Column<T>[], row: T): HTMLTableRowElement => {
  const tr = el('tr');
  for (const column of columns) {
    const td = el('td', '', column.end ? 'end' : '');
    td.append(column.value(row));
    tr.append(td);
  }
  return tr;
};

const table = <T>(columns: Column<T>[], rows: T[], total?: T) => {
  const node = el('table', '', 'data-table');
  const head = el('tr');
  for (const column of columns) {
    const th = el('th', column.label, column.end ? 'end' : '');
    th.scope = 'col';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  body.append(...rows.map((row) => tableRow(columns, row)));
  node.append(thead, body);
  if (total) {
    const foot = el('tfoot');
    foot.append(tableRow(columns, total));
    node.append(foot);
  }
  const scroll = el('div', '', 'table-scroll');
  scroll.append(node);
  return { element: scroll, body };
};

const section = (title: string, ...children: Node[]) => {
  const node = el('section');
  node.append(el('h2', title), ...children);
  return node;
};

const empty = (text: string) => el('p', text, 'muted');

/** 数の列を足し合わせた合計の行を作る */
const totalOf = <T extends object>(rows: T[], labels: Partial<T>): T => {
  const total = { ...labels } as Record<string, unknown>;
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'number') total[key] = ((total[key] as number | undefined) ?? 0) + value;
    }
  }
  return total as T;
};

const REFUND_REASONS: Record<string, string> = {
  error: 'エラー',
  refusal: 'モデルの拒否',
  lease_expired: '処理の中断',
};

const statusSection = ({ status: s, refunds }: AdminSummary) => {
  const lines: HTMLElement[] = [];
  const line = (text: string) => lines.push(el('p', text));
  const warn = (text: string) => lines.push(el('p', text, 'warning'));

  if (s.pauseReason === 'manual') warn('会話を停止しています（手動の停止）');
  else if (s.pauseReason === 'budget') warn('会話を停止しています（今日の予算に達しました）');
  else line('会話は動いています');

  line(`今日の費用 ${usd(s.costTodayMicroUsd)}（上限 ${usd(s.dailyBudgetMicroUsd)}、9:00 から）`);
  if (s.pauseReason !== 'budget' && s.costTodayMicroUsd >= s.dailyBudgetMicroUsd * adminConfig.budgetWarnRatio) {
    warn(`今日の費用が上限の ${adminConfig.budgetWarnRatio * 100}% を超えています`);
  }
  if (s.balanceMismatches > 0) warn(`残高が台帳やロットと合わない利用者が${count(s.balanceMismatches)}人います`);
  if (s.staleCheckouts > 0) {
    warn(`閉じていない決済が${count(s.staleCheckouts)}件あります（Stripe の Webhook を確認してください）`);
  }
  if (s.unrecoveredCheckouts > 0) {
    warn(`返金でクレジットを取り戻せなかった決済が${count(s.unrecoveredCheckouts)}件あります`);
  }
  if (refunds.length > 0) {
    const total = refunds.reduce((n, r) => n + r.count, 0);
    const detail = refunds.map((r) => `${REFUND_REASONS[r.reason] ?? r.reason} ${count(r.count)}`).join('、');
    warn(`返却された会話が24時間に${count(total)}件あります（${detail}）`);
  }
  return section('いまの状態', ...lines);
};

const periodNav = (days: number) => {
  const nav = el('nav', '', 'period-nav');
  nav.setAttribute('aria-label', '期間');
  for (const option of adminConfig.dayOptions) {
    const a = link(`?days=${option}`, `${option}日`);
    if (option === days) a.setAttribute('aria-current', 'page');
    nav.append(a);
  }
  return nav;
};

const cohortSection = ({ cohorts }: AdminSummary) => {
  const title = '登録した人のその後';
  if (cohorts.length === 0) return section(title, empty('この期間の登録はありません。'));
  type Row = AdminSummary['cohorts'][number];
  const columns: Column<Row>[] = [
    { label: '流入元', value: (r) => sourceLabel(r.source) },
    { label: 'キャンペーン', value: (r) => r.campaign },
    { label: '登録', value: (r) => count(r.signups), end: true },
    { label: '会話した', value: (r) => count(r.chatted), end: true },
    { label: `${adminConfig.chattedThreshold}往復以上`, value: (r) => count(r.chattedMany), end: true },
    { label: '別の日に再訪', value: (r) => count(r.returned), end: true },
    { label: '購入', value: (r) => count(r.buyers), end: true },
    { label: '売上', value: (r) => yen(r.revenueYen), end: true },
  ];
  const total = totalOf(cohorts, { source: '合計', campaign: '' } as Partial<Row>);
  return section(title, table(columns, cohorts, total).element);
};

const funnelSection = ({ funnel }: AdminSummary) => {
  // 人数と取り違えないよう、見出しに単位を書く
  const title = '登録するまで（回数）';
  if (funnel.length === 0) return section(title, empty('この期間の記録はありません。'));
  type Row = AdminSummary['funnel'][number];
  const columns: Column<Row>[] = [
    { label: '流入元', value: (r) => sourceLabel(r.source) },
    { label: '紹介ページ', value: (r) => count(r.lpView), end: true },
    { label: '見本を開始', value: (r) => count(r.demoStart), end: true },
    { label: '見本を完了', value: (r) => count(r.demoFinish), end: true },
    { label: 'ログイン画面', value: (r) => count(r.loginView), end: true },
    { label: 'リンク送信', value: (r) => count(r.linkRequested), end: true },
    { label: 'リンクを開いた', value: (r) => count(r.linkOpened), end: true },
  ];
  const total = totalOf(funnel, { source: '合計' } as Partial<Row>);
  return section(title, table(columns, funnel, total).element);
};

const dailySection = ({ daily }: AdminSummary) => {
  type Row = AdminSummary['daily'][number];
  const columns: Column<Row>[] = [
    { label: '日付', value: (r) => dayLabel(r.day) },
    { label: '紹介ページ', value: (r) => count(r.lpView), end: true },
    { label: '登録', value: (r) => count(r.signups), end: true },
    { label: '会話した人', value: (r) => count(r.chatUsers), end: true },
    { label: '会話', value: (r) => count(r.chats), end: true },
    { label: '売上', value: (r) => yen(r.revenueYen), end: true },
  ];
  return section('日別', table(columns, daily).element);
};

const userColumns: Column<AdminUser>[] = [
  {
    label: 'ID',
    value: (u) => {
      const cell = document.createDocumentFragment();
      cell.append(u.id);
      if (u.suspended) cell.append(el('span', '停止中', 'badge'));
      if (u.purchaseBlocked) cell.append(el('span', '購入停止中', 'badge'));
      return cell;
    },
  },
  { label: '登録', value: (u) => shortDateTime.format(u.createdAt) },
  { label: '流入元', value: (u) => sourceLabel(u.source) },
  { label: 'キャンペーン', value: (u) => u.campaign },
  { label: '会話', value: (u) => count(u.chats), end: true },
  { label: '会話した日数', value: (u) => count(u.chatDays), end: true },
  {
    label: '最後の会話',
    value: (u) => (u.lastChatAt === null ? 'なし' : shortDateTime.format(u.lastChatAt)),
    end: true,
  },
  { label: '残高', value: (u) => count(u.balance), end: true },
  { label: '購入額', value: (u) => yen(u.paidYen), end: true },
];

/** 管理者でなければ、API は 404 を返す */
class NotFound extends Error {}

const getJson = async <T>(url: string): Promise<T> => {
  const res = await fetch(url);
  if (res.status === 404) throw new NotFound();
  if (!res.ok) throw new Error(`admin: ${res.status}`);
  return (await res.json()) as T;
};

const usersSection = (first: AdminUsers) => {
  const title = '利用者';
  if (first.users.length === 0) return section(title, empty('利用者はまだいません。'));
  const list = table(userColumns, first.users);
  const more = el('button', 'さらに表示', 'secondary');
  more.type = 'button';
  more.hidden = !first.hasMore;
  const error = el('p', '', 'warning');
  error.setAttribute('role', 'status');
  let offset = first.users.length;
  more.addEventListener('click', () => {
    more.disabled = true;
    error.textContent = '';
    getJson<AdminUsers>(`/api/admin/users?offset=${offset}`)
      .then((page) => {
        list.body.append(...page.users.map((u) => tableRow(userColumns, u)));
        offset += page.users.length;
        more.hidden = !page.hasMore;
      })
      .catch(() => {
        error.textContent = '続きを読み込めませんでした。';
      })
      .finally(() => {
        more.disabled = false;
      });
  });
  return section(title, list.element, more, error);
};

const main = async () => {
  const requested = new URLSearchParams(location.search).get('days');
  const days = adminConfig.dayOptions.find((d) => String(d) === requested) ?? adminConfig.defaultDays;
  const [summary, users] = await Promise.all([
    getJson<AdminSummary>(`/api/admin/summary?days=${days}`),
    getJson<AdminUsers>('/api/admin/users'),
  ]);
  const at = summary.generatedAt;
  document.title = '管理 | GAL Chat AI';
  content.append(
    el('h1', '管理'),
    el('p', `${generatedDate.format(at)} ${clock.format(at)} 時点`, 'muted'),
    statusSection(summary),
    periodNav(days),
    cohortSection(summary),
    funnelSection(summary),
    dailySection(summary),
    usersSection(users),
  );
  status.textContent = '';
};

main().catch((e: unknown) => {
  if (e instanceof NotFound) {
    status.replaceChildren('ページが見つかりません。', link('/login', 'ログインの画面へ'));
    return;
  }
  status.textContent = '読み込めませんでした。時間をおいて再読み込みしてください。';
});
