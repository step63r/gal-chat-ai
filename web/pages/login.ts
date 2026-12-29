import { legalConfig } from '../../src/config/legal';
import { readAttribution } from '../lib/attribution';
import { byId, postJson } from '../lib/dom';
import { sendFunnel } from '../lib/funnel';

interface TurnstileApi {
  render(
    el: string,
    opts: {
      sitekey: string;
      action: string;
      theme: 'light' | 'dark' | 'auto';
      size: 'normal' | 'flexible' | 'compact';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  reset(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    onTurnstileLoad?: () => void;
  }
}

const form = byId<HTMLFormElement>('login-form');
const status = byId('status');
const emailInput = byId<HTMLInputElement>('email');
const ageInput = byId<HTMLInputElement>('age-confirmed');
const termsInput = byId<HTMLInputElement>('terms-agreed');
const button = form.querySelector('button[type="submit"]') as HTMLButtonElement;

let widgetId: string | null = null;
let turnstileToken: string | null = null;

sendFunnel('login_view');

// 送れるのは、Turnstile を通り、2つのチェックが両方入っているときだけ（サーバ側でも確かめる）
const updateButton = () => {
  button.disabled = !(turnstileToken && ageInput.checked && termsInput.checked);
};
ageInput.addEventListener('change', updateButton);
termsInput.addEventListener('change', updateButton);

// Turnstile のスクリプトは ?onload=onTurnstileLoad で、グローバルの関数を呼ぶ。
// このファイルは関数の中に閉じ込めてビルドされるので、window に明示的に置く。
// スクリプトの読み込みと、サイトキーの取得は、どちらが先に終わってもよいようにする
const turnstileLoaded = new Promise<void>((resolve) => {
  window.onTurnstileLoad = resolve;
});
const siteKey = fetch('/api/config')
  .then((res) => (res.ok ? res.json() : Promise.reject(new Error('config'))))
  .then((cfg: { turnstileSiteKey: string }) => cfg.turnstileSiteKey);

Promise.all([siteKey, turnstileLoaded])
  .then(([sitekey]) => {
    const turnstile = window.turnstile;
    if (!turnstile) throw new Error('turnstile');
    widgetId = turnstile.render('#turnstile', {
      sitekey,
      // サーバ側でも同じ値を照合し、他のページ用のトークンを流用させない
      action: 'login',
      // 画面が黒基調なので、端末の設定にかかわらず暗い見た目にそろえる
      theme: 'dark',
      // flexible でも幅は最小 300px で、それより狭い画面では右側が切れるので、小さい版にする
      size: byId('turnstile').clientWidth < 300 ? 'compact' : 'flexible',
      callback: (token) => {
        turnstileToken = token;
        updateButton();
      },
      'expired-callback': () => {
        turnstileToken = null;
        updateButton();
      },
      'error-callback': () => {
        turnstileToken = null;
        updateButton();
        status.textContent = '確認の読み込みに失敗しました。ページを再読み込みしてください。';
      },
    });
  })
  .catch(() => {
    status.textContent = '確認の読み込みに失敗しました。時間をおいて再読み込みしてください。';
  });

const errorCode = async (res: Response): Promise<string | null> => {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
};

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!turnstileToken || !ageInput.checked || !termsInput.checked) return;
  button.disabled = true;
  status.textContent = '送信中…';
  try {
    const res = await postJson('/api/auth/login-link', {
      email: emailInput.value,
      turnstileToken,
      ageConfirmed: ageInput.checked,
      termsVersion: legalConfig.termsVersion,
      attribution: readAttribution(),
    });
    const error = res.ok ? null : await errorCode(res);
    // 登録済みかどうかで応答を変えない仕様なので、成功時の文言も一つにする
    status.textContent = res.ok
      ? [
          'メールを送りました。届いたリンクは15分間有効です。',
          '数分たっても届かないときは、迷惑メールフォルダも確認してください。差出人は no-reply@gal-chat.jp です。Outlook・Hotmail では、迷惑メールに入ることがあります。',
        ].join('\n')
      : error === 'consent_required'
        ? '利用規約が更新されました。ページを再読み込みして、内容を確認してください。'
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
    if (widgetId !== null) window.turnstile?.reset(widgetId);
  }
});
