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
