import { byId } from '../lib/dom';

// 相談窓口の一覧（GET /api/support、内容は src/config/support.ts）。困っている人がすぐ見られるよう、ログインなしで表示する

interface Contact {
  category: string;
  name: string;
  phone?: string;
  hours?: string;
  note?: string;
  url: string;
}

interface SupportResponse {
  checkedAt: string;
  categories: Record<string, string>;
  contacts: Contact[];
}

const status = byId('status');
const container = byId('contacts');
const checked = byId('checked');

const text = (tag: string, value: string, className?: string): HTMLElement => {
  const el = document.createElement(tag);
  el.textContent = value;
  if (className) el.className = className;
  return el;
};

/** 設定から来る URL でも、http(s) 以外（javascript: など）はリンクにしない */
const safeUrl = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
};

const renderContact = (c: Contact): HTMLElement => {
  const item = document.createElement('li');
  item.className = 'contact';
  item.append(text('h3', c.name));
  if (c.phone) {
    const p = document.createElement('p');
    const tel = document.createElement('a');
    // tel: の中の # は、URL では %23 と書く必要がある
    tel.href = `tel:${encodeURIComponent(c.phone.replace(/-/g, ''))}`;
    tel.textContent = c.phone;
    tel.className = 'phone';
    p.append('電話：', tel);
    item.append(p);
  }
  if (c.hours) item.append(text('p', `受付：${c.hours}`));
  if (c.note) item.append(text('p', c.note, 'muted'));
  const href = safeUrl(c.url);
  if (href) {
    const p = document.createElement('p');
    const a = document.createElement('a');
    a.href = href;
    a.textContent = '窓口のページを開く';
    a.rel = 'noopener noreferrer';
    a.target = '_blank';
    p.append(a);
    item.append(p);
  }
  return item;
};

const main = async () => {
  const res = await fetch('/api/support');
  if (!res.ok) throw new Error(`support: ${res.status}`);
  const data = (await res.json()) as SupportResponse;
  // 分類は、設定に書いた順に並べる（緊急の窓口を先頭にするため）
  for (const [category, label] of Object.entries(data.categories)) {
    const contacts = data.contacts.filter((c) => c.category === category);
    if (contacts.length === 0) continue;
    const section = document.createElement('section');
    section.append(text('h2', label));
    const list = document.createElement('ul');
    list.className = 'contacts';
    list.append(...contacts.map(renderContact));
    section.append(list);
    container.append(section);
  }
  status.textContent = '';
  checked.textContent = `この一覧は ${data.checkedAt} 時点で、各窓口の公式の案内を確認したものです。受付時間などは変わることがあるので、最新の情報は各窓口のページで確認してください。`;
};

main().catch(() => {
  status.textContent = '一覧を読み込めませんでした。時間をおいて再読み込みしてください。';
});
