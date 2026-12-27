import { fetchMe, link, postJson } from './dom';
import { accountKeyFor, createRetention } from './history-storage';
import { setupMenu } from './menu';

// 会話画面以外のページのメニュー。ページごとの HTML に同じ内容を書き写さないよう、ここで組み立てる。
// 会話画面は、履歴の操作があり、JS が動かなくてもプライバシーポリシーへのリンクが残るように、chat.html に直接書いてある

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const iconButton = (id: string, label: string, iconClass: string): HTMLButtonElement => {
  const button = el('button', 'icon-button');
  button.id = id;
  button.type = 'button';
  button.setAttribute('aria-label', label);
  const icon = el('span', iconClass);
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon);
  return button;
};

const listItem = (href: string, text: string, className = ''): HTMLLIElement => {
  const li = el('li');
  const a = link(href, text);
  a.className = className;
  li.append(a);
  return li;
};

const logout = async (button: HTMLButtonElement) => {
  button.disabled = true;
  try {
    // 会話画面と同じく、この端末に残した会話も消す。別のタブでログインし直している場合があるので、押した時点で確かめる
    const me = await fetchMe();
    if (me) {
      // 保存が禁止されたブラウザでは参照するだけで例外になるが、その場合は消すものもない
      try {
        const retention = createRetention(
          { session: sessionStorage, local: localStorage },
          await accountKeyFor(me.email),
        );
        if (retention.isKeep() && !confirm('ログアウトすると、この端末に残した会話も消えます。ログアウトしますか？')) {
          button.disabled = false;
          return;
        }
        retention.clearAll();
      } catch {
        // 消せなくても、ログアウトは止めない
      }
    }
    await postJson('/api/auth/logout', {});
    location.replace('/login');
  } catch {
    button.disabled = false;
    alert('ログアウトできませんでした。通信を確認して、もう一度試してください。');
  }
};

export const mountSiteMenu = () => {
  const header = document.querySelector('.app-header');
  if (!header) return;

  const openButton = iconButton('menu-button', 'メニューを開く', 'hamburger');
  openButton.setAttribute('aria-expanded', 'false');
  openButton.setAttribute('aria-controls', 'menu');
  header.append(openButton);

  const overlay = el('div', 'menu-overlay');
  overlay.id = 'menu-overlay';

  const nav = el('nav', 'menu');
  nav.id = 'menu';
  nav.setAttribute('aria-label', 'メニュー');
  nav.inert = true;

  const head = el('div', 'menu-head');
  head.append(el('span', 'menu-heading', 'メニュー'), iconButton('menu-close', 'メニューを閉じる', 'close-icon'));

  const balance = el('p', 'menu-balance');
  balance.setAttribute('role', 'status');
  balance.hidden = true;

  // ログインの状態が分かるまでは、どちらでも使えるリンクだけを出す
  const settings = listItem('/settings', '設定', 'menu-item');
  settings.hidden = true;
  const login = listItem('/login', 'ログイン / 登録', 'menu-item');
  login.hidden = true;
  const list = el('ul', 'menu-list');
  list.append(
    listItem('/chat', '会話する', 'menu-item'),
    listItem('/billing/', 'クレジットを追加', 'menu-item'),
    settings,
    listItem('/support', '相談窓口', 'menu-item'),
    login,
  );

  const legal = el('ul', 'menu-legal');
  legal.append(
    listItem('/terms', '利用規約'),
    listItem('/privacy', 'プライバシーポリシー'),
    listItem('/legal', '特定商取引法に基づく表記'),
  );

  const foot = el('div', 'menu-foot');
  foot.hidden = true;
  const logoutButton = el('button', 'menu-logout', 'ログアウト');
  logoutButton.type = 'button';
  logoutButton.addEventListener('click', () => void logout(logoutButton));
  foot.append(logoutButton);

  nav.append(head, balance, list, el('p', 'menu-note', 'このサービスの会話の相手は AI です。'), legal, foot);
  header.after(overlay, nav);
  setupMenu();

  void fetchMe()
    .then((me) => {
      if (!me) {
        login.hidden = false;
        return;
      }
      // トップの登録ボタンを「会話をつづける」に替える（app.css）。同じ問い合わせを2回しないよう、ここで印を付ける
      document.documentElement.classList.add('signed-in');
      balance.textContent = `残高：${me.balance} クレジット`;
      balance.hidden = false;
      settings.hidden = false;
      foot.hidden = false;
    })
    .catch(() => {
      balance.textContent = '残高：取得できませんでした';
      balance.hidden = false;
    });
};
