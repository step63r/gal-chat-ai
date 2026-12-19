// トークンは # 以降に置いてあるので、サーバのアクセスログや Referer には載らない。
// 自動で POST せずボタンを押させるのは、メールのリンクスキャナがプレビューしただけでトークンを消費するのを防ぐため
const button = document.getElementById('verify');
const status = document.getElementById('status');
const token = new URLSearchParams(location.hash.slice(1)).get('token');
// 画面の共有やブラウザ履歴からトークンが漏れないよう、読んだらすぐ URL から消す
history.replaceState(null, '', location.pathname);

if (!token) {
  status.textContent = 'リンクが正しくありません。もう一度ログインからやり直してください。';
} else {
  button.disabled = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '確認中…';
    try {
      const res = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.created && !data.granted) {
          // 配布されなかった理由（同じ回線からの登録数など）は、悪用の手がかりになるので細かく出さない
          status.textContent =
            'アカウントを作成しました。お使いの環境では、無料クレジットの配布条件を満たさなかったため、今回は配布されていません。';
          const next = document.createElement('a');
          next.href = '/';
          next.textContent = 'トップへ進む';
          status.after(next);
          return;
        }
        location.replace('/');
        return;
      }
      status.textContent =
        res.status === 403
          ? 'このアカウントは利用できません。'
          : 'リンクの期限が切れているか、すでに使われています。もう一度ログインからやり直してください。';
    } catch {
      status.textContent = '通信に失敗しました。';
      button.disabled = false;
    }
  });
}
