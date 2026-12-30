import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHARACTER_IDS, type CharacterId } from '../src/config/characters';
import { greetings } from '../src/config/greetings';
import { VOICE_BUTTON_LABEL } from '../src/config/voice';

// 会話画面（web/pages/chat.ts）を、最小限の DOM の代わりの上で動かす。
// 直接 import すると、DOM の型がないテストの型チェックが画面のコードまで見て失敗するので、glob で読み込む
const loadChat = Object.values(import.meta.glob('../web/pages/chat.ts'))[0]!;

class FakeElement {
  children: (FakeElement | string)[] = [];
  parent: FakeElement | null = null;
  listeners = new Map<string, ((ev: unknown) => void)[]>();
  className = '';
  value = '';
  placeholder = 'AI に話しかける（Ctrl + Enter で送信）';
  type = '';
  src = '';
  alt = '';
  hidden = false;
  disabled = false;
  readOnly = false;
  checked = false;
  inert = false;
  scrollTop = 0;
  scrollHeight = 0;
  offsetWidth = 0;
  private text = '';

  constructor(readonly tag: string) {}

  get textContent(): string {
    return this.children.length === 0
      ? this.text
      : this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(value: string) {
    this.children = [];
    this.text = value;
  }

  classList = {
    add: (name: string) => this.classList.toggle(name, true),
    remove: (name: string) => this.classList.toggle(name, false),
    contains: (name: string) => this.className.split(' ').includes(name),
    toggle: (name: string, on: boolean) => {
      const names = new Set(this.className.split(' ').filter(Boolean));
      if (on) names.add(name);
      else names.delete(name);
      this.className = [...names].join(' ');
    },
  };

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) if (typeof node !== 'string') node.parent = this;
    this.children.push(...nodes);
  }
  replaceChildren() {
    this.children = [];
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  find(match: (el: FakeElement) => boolean): FakeElement[] {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [...(match(c) ? [c] : []), ...c.find(match)]));
  }
  querySelector(selector: string) {
    return this.find((el) => el.classList.contains(selector.slice(1)))[0] ?? null;
  }
  addEventListener(type: string, listener: (ev: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  fire(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault: () => {} });
  }
  async decode() {}
  setAttribute() {}
  focus() {}
  blur() {}
}

const memoryStorage = () => {
  const data = new Map<string, string>();
  const state = { full: false };
  return {
    data,
    state,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.full) throw new Error('QuotaExceededError');
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
};

const createStorages = () => ({ session: memoryStorage(), local: memoryStorage() });

const reply = () =>
  new Response('event: delta\ndata: {"text":"うんうん"}\n\nevent: done\ndata: {"stopReason":"end","sig":"s"}\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

interface OpenOptions {
  storages?: ReturnType<typeof createStorages>;
  email?: string;
  character?: CharacterId;
  touch?: boolean;
  chat?: () => Response;
}

/** 画面の読み込みを再現する。chat.ts は読み込んだ時点で動くので、毎回読み直す */
const openPage = async ({
  storages = createStorages(),
  email = 'a@example.com',
  character = 'anego',
  touch = false,
  chat = reply,
}: OpenOptions = {}) => {
  const elements = new Map<string, FakeElement>();
  const byId = (id: string) => {
    const el = elements.get(id) ?? new FakeElement(id);
    elements.set(id, el);
    return el;
  };
  const sent: { message: string; history: unknown[] }[] = [];

  vi.stubGlobal('document', {
    getElementById: byId,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    visibilityState: 'hidden',
  });
  vi.stubGlobal('location', { search: `?character=${character}`, replace: vi.fn(), reload: vi.fn() });
  vi.stubGlobal('window', { history: { replaceState: () => {} } });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' && touch,
    addEventListener: () => {},
  }));
  vi.stubGlobal('Image', FakeElement.bind(null, 'img'));
  vi.stubGlobal('sessionStorage', storages.session);
  vi.stubGlobal('localStorage', storages.local);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json({ email, balance: 10 });
    sent.push(JSON.parse(init!.body as string));
    return chat();
  });
  vi.resetModules();
  await loadChat();

  const messages = byId('messages');
  const input = byId('message');
  const idle = () => vi.waitFor(() => expect(input.readOnly).toBe(false));
  await vi.waitFor(() => expect(byId('logout').disabled).toBe(false));

  const isVoice = (el: FakeElement) => el.classList.contains('voice-button');
  // 音声の再生ボタンは、話題の例や確認のボタンとは別に数える
  const buttons = () => messages.find((el) => el.tag === 'button' && !isVoice(el));
  const button = (text: string) => buttons().find((b) => b.textContent === text);

  return {
    storages,
    sent,
    input,
    byId,
    buttons: () => buttons().map((b) => b.textContent),
    voiceButtons: () => messages.find(isVoice).map((b) => b.textContent),
    click: (text: string) => button(text)!.fire('click'),
    bodies: () => messages.find((el) => el.className === 'msg-body').map((el) => el.textContent),
    send: async (text: string) => {
      input.value = text;
      byId('chat-form').fire('submit');
      await idle();
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('最初のひとこと', () => {
  it.each(CHARACTER_IDS)('%s は、履歴がなければ初めてのあいさつと3つの話題の例を出す', async (character) => {
    const page = await openPage({ character });
    const { first, topics } = greetings[character];
    expect(page.bodies()).toEqual([first]);
    expect(topics).toHaveLength(3);
    expect(page.buttons()).toEqual(topics);
  });

  it('話題の例を押しても、入力欄に入るだけで送らない', async () => {
    const page = await openPage();
    const [topic] = greetings.anego.topics;
    page.click(topic);
    expect(page.input.value).toBe(topic);
    expect(page.byId('counter').textContent).toBe(`${topic.length} / 1000`);
    expect(page.sent).toEqual([]);
  });

  it('文字数は、上限の8割を超えたときだけ見せる', async () => {
    const page = await openPage();
    const type = (length: number) => {
      page.input.value = 'あ'.repeat(length);
      page.input.fire('input');
      return page.byId('counter').classList.contains('is-quiet');
    };
    expect(type(800)).toBe(true);
    expect(type(801)).toBe(false);
    expect(type(0)).toBe(true);
  });

  it('あいさつは履歴に保存せず、API にも送らない。話題の例は1通目で消える', async () => {
    const page = await openPage();
    await page.send('やっほー');
    expect(page.sent[0]!.history).toEqual([]);
    expect(page.buttons()).not.toContain(greetings.anego.topics[0]);

    await page.send('つづき');
    expect(page.sent[1]!.history).toEqual([
      { role: 'user', content: 'やっほー' },
      { role: 'assistant', content: 'うんうん', sig: 's' },
    ]);
    expect([...page.storages.session.data.values()].join()).not.toContain(greetings.anego.first);
  });

  it('履歴がある状態で開くと、戻ってきたときのあいさつだけを出す', async () => {
    const first = await openPage();
    await first.send('やっほー');
    const again = await openPage({ storages: first.storages });
    expect(again.bodies()).toEqual(['やっほー', 'うんうん', greetings.anego.returning]);
    expect(again.buttons()).toEqual([]);
  });

  it('会話を消したあとは、初めてのあいさつに戻る', async () => {
    const page = await openPage();
    await page.send('やっほー');
    vi.stubGlobal('confirm', () => true);
    page.byId('clear-history').fire('click');
    expect(page.bodies()).toEqual([greetings.anego.first]);
    expect(page.buttons()).toEqual(greetings.anego.topics);
  });

  it('タッチ端末では、入力欄にキー操作の案内を出さない', async () => {
    expect((await openPage({ touch: true })).input.placeholder).toBe('AI に話しかける');
    expect((await openPage()).input.placeholder).toContain('Ctrl + Enter');
  });
});

describe('あいさつの音声', () => {
  it('Natsuna のあいさつにだけ再生ボタンがあり、AI の返答には付かない', async () => {
    const page = await openPage();
    expect(page.voiceButtons()).toEqual([VOICE_BUTTON_LABEL]);
    await page.send('やっほー');
    expect(page.voiceButtons()).toEqual([VOICE_BUTTON_LABEL]);
    expect((await openPage({ character: 'downer' })).voiceButtons()).toEqual([]);
  });
});

describe('会話を残すかの確認', () => {
  const answers = ['残す', '残さない'];

  it('最初の返答のあとに1回だけ出す', async () => {
    const page = await openPage();
    expect(page.buttons()).not.toContain('残す');
    await page.send('やっほー');
    expect(page.buttons()).toEqual(answers);
    await page.send('つづき');
    expect(page.buttons()).toEqual(answers);
  });

  it('返答に失敗したときは出さない', async () => {
    const page = await openPage({ chat: () => Response.json({ error: 'x' }, { status: 500 }) });
    await page.send('やっほー');
    expect(page.buttons()).toEqual([]);
  });

  it.each(answers)('「%s」を選んだら、会話を消しても、開き直しても出さない', async (answer) => {
    const page = await openPage();
    await page.send('やっほー');
    page.click(answer);
    expect(page.buttons()).toEqual([]);

    const again = await openPage({ storages: page.storages });
    vi.stubGlobal('confirm', () => true);
    again.byId('clear-history').fire('click');
    await again.send('もう一回');
    expect(again.buttons()).toEqual([]);
  });

  it('別のアカウントでは出る', async () => {
    const page = await openPage();
    await page.send('やっほー');
    page.click('残さない');

    const other = await openPage({ storages: page.storages, email: 'b@example.com' });
    await other.send('やっほー');
    expect(other.buttons()).toEqual(answers);
  });

  it('「残す」で、全キャラの履歴が localStorage に移り、メニューの表示も変わる', async () => {
    const storages = createStorages();
    await (await openPage({ storages, character: 'downer' })).send('やっほー');
    const page = await openPage({ storages, character: 'anego' });
    await page.send('やっほー');
    page.click('残す');

    const historyKeys = [...storages.local.data.keys()].filter((k) => k.startsWith('chat:v1:'));
    expect(historyKeys.map((k) => k.split(':').at(-1)).sort()).toEqual(['anego', 'downer']);
    expect(storages.session.data.size).toBe(0);
    expect(page.byId('keep-history').checked).toBe(true);
    expect(page.byId('history-note').textContent).toContain('この端末に残ります');
  });

  it('移せなければ、履歴は元のままで、メニューと同じ文面で知らせる', async () => {
    const page = await openPage();
    await page.send('やっほー');
    const before = [...page.storages.session.data];
    page.storages.local.state.full = true;
    page.click('残す');

    expect([...page.storages.session.data]).toEqual(before);
    expect(page.byId('keep-history').checked).toBe(false);
    expect(page.byId('keep-status').textContent).toBe('このブラウザでは、設定を変えられませんでした。');
    expect(page.bodies().at(-1)).toBe('このブラウザでは、設定を変えられませんでした。');
  });

  it('すでに残す設定の人には出さない', async () => {
    const page = await openPage();
    const checkbox = page.byId('keep-history');
    checkbox.checked = true;
    checkbox.fire('change');
    await page.send('やっほー');
    expect(page.buttons()).toEqual([]);
  });

  it('答える前にメニューで切り替えたら、お知らせを閉じる', async () => {
    const page = await openPage();
    await page.send('やっほー');
    const checkbox = page.byId('keep-history');
    checkbox.checked = true;
    checkbox.fire('change');
    expect(page.buttons()).toEqual([]);
  });
});
