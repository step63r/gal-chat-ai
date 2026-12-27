import { byId, link, postJson } from '../lib/dom';

// 文言で購入を急かさない（CLAUDE.md 6章）
const balanceEl = byId('balance');
const lotsEl = byId('lots');
const packsEl = byId('packs');
const status = byId('status');

interface Pack {
  id: string;
  name: string;
  credits: number;
  amount: number;
  currency: string;
}

interface Credits {
  balance: number;
  lots: { remaining: number; usableThrough: string }[];
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')}円（税込）`;
const jaDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${y}年${m}月${d}日`;
};

const loadBalance = async (): Promise<boolean> => {
  const res = await fetch('/api/credits');
  if (res.status === 401) {
    balanceEl.textContent = '購入にはログインが必要です。';
    balanceEl.append(' ', link('/login', 'ログインする'));
    return false;
  }
  if (!res.ok) throw new Error('credits');
  const credits = (await res.json()) as Credits;
  balanceEl.textContent = `現在の残高：${credits.balance} クレジット`;
  // 失効の前に分かるよう、期限ごとの内訳を出す（期限の近い順）
  for (const lot of credits.lots) {
    const li = document.createElement('li');
    li.textContent = `${jaDate(lot.usableThrough)}まで：${lot.remaining} クレジット`;
    lotsEl.append(li);
  }
  return true;
};

const buy = async (packId: string, button: HTMLButtonElement) => {
  button.disabled = true;
  status.textContent = '決済画面を準備しています…';
  try {
    // 二度押しや再送で決済画面が二重にできないよう、押すたびの ID を送る
    const res = await postJson('/api/billing/checkout', { packId, requestId: crypto.randomUUID() });
    if (res.ok) {
      const { url } = (await res.json()) as { url: string };
      location.assign(url);
      return;
    }
    status.textContent =
      res.status === 429
        ? '短い時間に何度も操作されたため、少し時間をおいてください。'
        : res.status === 403
          ? 'このアカウントでは現在購入できません。'
          : '決済画面を準備できませんでした。時間をおいて試してください。';
  } catch {
    status.textContent = '通信に失敗しました。';
  }
  button.disabled = false;
};

const main = async () => {
  const loggedIn = await loadBalance();
  const { packs, live } = (await (await fetch('/api/billing/packs')).json()) as { packs: Pack[]; live?: boolean };
  byId('test-mode').hidden = live === true;
  for (const p of packs) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${p.credits} クレジット：${yen(p.amount)}`;
    button.disabled = !loggedIn;
    button.addEventListener('click', () => buy(p.id, button));
    li.append(button);
    packsEl.append(li);
  }
};
main().catch(() => {
  status.textContent = '読み込みに失敗しました。';
});
