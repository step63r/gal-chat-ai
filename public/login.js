// ビルド工程を入れるまで（マイルストーン8）、素の JS で書く
const form = document.getElementById('login-form');
const status = document.getElementById('status');

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  status.textContent = '送信中…';
  try {
    const res = await fetch('/api/auth/login-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: form.email.value }),
    });
    // 登録済みかどうかで応答を変えない仕様なので、成功時の文言も一つにする
    status.textContent = res.ok
      ? 'メールを確認してください。届いたリンクは15分間有効です。'
      : res.status === 400
        ? 'このメールアドレスは使えません。'
        : 'エラーが発生しました。時間をおいて試してください。';
  } catch {
    status.textContent = '通信に失敗しました。';
  } finally {
    button.disabled = false;
  }
});
