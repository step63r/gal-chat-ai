import { byId } from '../lib/dom';

// 設定画面（今は呼び名だけ）。使える文字の検証はサーバが行う（src/settings/route.ts）。ここでは長さだけ先に知らせる

interface Settings {
  userName: string | null;
  defaultUserName: string;
  maxLength: number;
}

const form = byId<HTMLFormElement>('settings-form');
const input = byId<HTMLInputElement>('user-name');
const hint = byId('hint');
const saveButton = byId<HTMLButtonElement>('save');
const resetButton = byId<HTMLButtonElement>('reset');
const status = byId('status');

let defaultUserName = '';

const setBusy = (busy: boolean) => {
  input.disabled = busy;
  saveButton.disabled = busy;
  resetButton.disabled = busy;
};

const save = async (userName: string | null) => {
  setBusy(true);
  status.textContent = '保存しています…';
  try {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userName }),
    });
    if (res.status === 401) {
      location.replace('/login');
      return;
    }
    if (!res.ok) {
      status.textContent =
        res.status === 400
          ? '使えない文字が含まれています。文字・数字・長音（ー）・中黒（・）・間の空白だけが使えます。'
          : '保存できませんでした。時間をおいて試してください。';
      return;
    }
    const saved = (await res.json()) as { userName: string | null };
    input.value = saved.userName ?? '';
    status.textContent = `保存しました。次の会話から「${saved.userName ?? defaultUserName}」と呼ばれます。`;
  } catch {
    status.textContent = '通信に失敗しました。';
  } finally {
    setBusy(false);
  }
};

const main = async () => {
  const res = await fetch('/api/settings');
  if (res.status === 401) {
    location.replace('/login');
    return;
  }
  if (!res.ok) throw new Error(`settings: ${res.status}`);
  const settings = (await res.json()) as Settings;
  defaultUserName = settings.defaultUserName;
  input.maxLength = settings.maxLength;
  input.placeholder = settings.defaultUserName;
  input.value = settings.userName ?? '';
  hint.textContent = `${settings.maxLength}文字まで。空のまま保存すると「${settings.defaultUserName}」と呼ばれます。文字・数字・長音（ー）・中黒（・）・間の空白が使えます。`;
  setBusy(false);
};

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  void save(input.value === '' ? null : input.value);
});

resetButton.addEventListener('click', () => {
  void save(null);
});

main().catch(() => {
  status.textContent = '読み込みに失敗しました。時間をおいて再読み込みしてください。';
});
