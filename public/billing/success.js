// この画面を開いたことは付与の根拠にならない。サーバが Stripe に決済の状態を問い合わせて判定する
const status = document.getElementById('status');
const sessionId = new URLSearchParams(location.search).get('session_id');
history.replaceState(null, '', location.pathname);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const confirmPurchase = async () => {
  if (!sessionId) {
    status.textContent = '購入の情報が見つかりません。';
    return;
  }
  // カード決済でも、決済の確定が届くまで少しかかることがあるので、数回だけ確かめる
  for (let i = 0; i < 5; i++) {
    const res = await fetch('/api/billing/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    if (res.ok) {
      const body = await res.json();
      if (body.status === 'paid') {
        status.textContent = `購入が反映されました。現在の残高：${body.balance} クレジット`;
        return;
      }
    } else if (res.status === 401) {
      // 決済は Stripe の画面で完了しており、付与は Webhook でも行われる。ここではログインを案内するだけにする
      status.textContent = 'ログインしていないため、この画面では反映を確認できません。ログインして残高を確認してください。';
      return;
    } else if (res.status !== 502 && res.status !== 503) {
      status.textContent = '購入の確認ができませんでした。反映されない場合は、時間をおいて残高を確認してください。';
      return;
    }
    await sleep(2000);
  }
  status.textContent = '反映に時間がかかっています。数分後に残高を確認してください。';
};
confirmPurchase().catch(() => {
  status.textContent = '通信に失敗しました。時間をおいて残高を確認してください。';
});
