import { byId, link, postJson } from '../lib/dom';

// トークンは # 以降に置いてあるので、サーバのアクセスログや Referer には載らない。
// 自動で POST せずボタンを押させるのは、メールのリンクスキャナがプレビューしただけでトークンを消費するのを防ぐため
const button = byId<HTMLButtonElement>('verify');
const status = byId('status');
const token = new URLSearchParams(location.hash.slice(1)).get('token');

if (!token) {
  status.textContent = 'リンクが正しくありません。もう一度ログインからやり直してください。';
} else {
  button.disabled = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    // 画面の共有やブラウザ履歴に残さないよう URL から消す。押す前に消すと、再読み込みや
    // アプリ内ブラウザから「ブラウザで開く」をしたときにトークンが失われる
    history.replaceState(null, '', location.pathname);
    status.textContent = '確認中…';
    try {
      const res = await postJson('/api/auth/verify', { token });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { created?: boolean; granted?: boolean };
        if (data.created && !data.granted) {
          // 配布されなかった理由（同じ回線からの登録数など）は、悪用の手がかりになるので細かく出さない
          status.textContent =
            'アカウントを作成しました。お使いの環境では、無料クレジットの配布条件を満たさなかったため、今回は配布されていません。';
          status.after(link('/chat', '会話へ進む'));
          return;
        }
        location.replace('/chat');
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
