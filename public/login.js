// ビルド工程を入れるまで（マイルストーン8）、素の JS で書く
const form = document.getElementById('login-form');
const status = document.getElementById('status');
const button = form.querySelector('button');

let widgetId = null;
let turnstileToken = null;

// Turnstile のスクリプトの読み込みと、サイトキーの取得は、どちらが先に終わってもよいようにする
const turnstileLoaded = new Promise((resolve) => {
  window.onTurnstileLoad = resolve;
});
const siteKey = fetch('/api/config')
  .then((res) => (res.ok ? res.json() : Promise.reject(new Error('config'))))
  .then((cfg) => cfg.turnstileSiteKey);

Promise.all([siteKey, turnstileLoaded])
  .then(([sitekey]) => {
    widgetId = window.turnstile.render('#turnstile', {
      sitekey,
      // サーバ側でも同じ値を照合し、他のページ用のトークンを流用させない
      action: 'login',
      callback: (token) => {
        turnstileToken = token;
        button.disabled = false;
      },
      'expired-callback': () => {
        turnstileToken = null;
        button.disabled = true;
      },
      'error-callback': () => {
        turnstileToken = null;
        button.disabled = true;
        status.textContent = '確認の読み込みに失敗しました。ページを再読み込みしてください。';
      },
    });
  })
  .catch(() => {
    status.textContent = '確認の読み込みに失敗しました。時間をおいて再読み込みしてください。';
  });

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!turnstileToken) return;
  button.disabled = true;
  status.textContent = '送信中…';
  try {
    const res = await fetch('/api/auth/login-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: form.email.value, turnstileToken }),
    });
    // 登録済みかどうかで応答を変えない仕様なので、成功時の文言も一つにする
    status.textContent = res.ok
      ? 'メールを確認してください。届いたリンクは15分間有効です。'
      : res.status === 400
        ? 'このメールアドレスは使えません。'
        : res.status === 403
          ? '確認に失敗しました。もう一度試してください。'
          : res.status === 429
            ? '短い時間に送信が多すぎます。しばらく時間をおいて試してください。'
            : 'エラーが発生しました。時間をおいて試してください。';
  } catch {
    status.textContent = '通信に失敗しました。';
  } finally {
    // トークンは1回限りなので、送るたびに新しいものを取り直す（取れたら callback でボタンが戻る）
    turnstileToken = null;
    if (widgetId !== null) window.turnstile.reset(widgetId);
  }
});
