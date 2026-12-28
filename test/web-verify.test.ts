import { afterEach, describe, expect, it, vi } from 'vitest';

const TOKEN = 'dummy-token-abcdefghijklmnop';
// 直接 import すると、DOM の型がないテストの型チェックが画面のコードまで見て失敗するので、glob で読み込む
const loadVerify = Object.values(import.meta.glob('../web/pages/verify.ts'))[0]!;

/** 画面の読み込みを再現する。verify.ts は読み込んだ時点で動くので、毎回読み直す */
const openPage = async (hash: string) => {
  const location = { hash, pathname: '/auth/verify.html', replace: vi.fn() };
  const history = {
    replaceState: vi.fn((_state: unknown, _title: string, _url: string) => {
      location.hash = '';
    }),
  };
  let click: (() => Promise<void>) | undefined;
  const button = {
    disabled: true,
    addEventListener: (_type: string, listener: () => Promise<void>) => {
      click = listener;
    },
  };
  const status = { textContent: '' };
  const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
  vi.stubGlobal('document', { getElementById: (id: string) => (id === 'verify' ? button : status) });
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal('fetch', fetchFn);
  vi.resetModules();
  await loadVerify();
  return { location, history, button, status, fetchFn, click: () => click!() };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ログインの確認画面', () => {
  it('ボタンを押すまでは URL にトークンを残し、開き直してもログインできる', async () => {
    const first = await openPage(`#token=${TOKEN}`);
    expect(first.history.replaceState).not.toHaveBeenCalled();
    expect(first.fetchFn).not.toHaveBeenCalled();

    const reloaded = await openPage(first.location.hash);
    expect(reloaded.button.disabled).toBe(false);
  });

  it('ボタンを押したら、送る前に URL からトークンを消す', async () => {
    const page = await openPage(`#token=${TOKEN}`);
    await page.click();

    expect(page.history.replaceState).toHaveBeenCalledWith(null, '', '/auth/verify.html');
    expect(page.history.replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      page.fetchFn.mock.invocationCallOrder[0]!,
    );
    expect(JSON.parse(page.fetchFn.mock.calls[0]![1].body as string)).toEqual({ token: TOKEN });
    expect(page.location.replace).toHaveBeenCalledWith('/chat');
  });

  it('トークンがなければ、ボタンを押せないまま案内する', async () => {
    const page = await openPage('');
    expect(page.button.disabled).toBe(true);
    expect(page.status.textContent).toContain('リンクが正しくありません');
  });
});
