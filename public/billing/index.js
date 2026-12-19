// ビルド工程を入れるまで（マイルストーン8）、素の JS で書く。文言で購入を急かさない（CLAUDE.md 6章）
const balanceEl = document.getElementById('balance');
const packsEl = document.getElementById('packs');
const status = document.getElementById('status');

const yen = (n) => `${n.toLocaleString('ja-JP')}円（税込）`;

const loadBalance = async () => {
  const res = await fetch('/api/me');
  if (res.status === 401) {
    balanceEl.textContent = '購入にはログインが必要です。';
    const a = document.createElement('a');
    a.href = '/login';
    a.textContent = 'ログインする';
    balanceEl.append(' ', a);
    return false;
  }
  const me = await res.json();
  balanceEl.textContent = `現在の残高：${me.balance} クレジット`;
  return true;
};

const buy = async (packId, button) => {
  button.disabled = true;
  status.textContent = '決済画面を準備しています…';
  try {
    const res = await fetch('/api/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // 二度押しや再送で決済画面が二重にできないよう、押すたびの ID を送る
      body: JSON.stringify({ packId, requestId: crypto.randomUUID() }),
    });
    if (res.ok) {
      const { url } = await res.json();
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
  const { packs } = await (await fetch('/api/billing/packs')).json();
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
