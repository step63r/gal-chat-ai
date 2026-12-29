import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../public/index.html?raw';
import { CHARACTER_IDS, characters } from '../src/config/characters';
import { demoInitialEmotion, demoScripts, demoSignupLabel } from '../src/config/demo';

const lines = CHARACTER_IDS.flatMap((id) => demoScripts[id].flat()).flatMap((c) => [c.user, c.reply]);
const demoHtml = indexHtml.slice(indexHtml.indexOf('<section id="demo"'), indexHtml.indexOf('<section id="demo-static"'));

describe('見本の会話の文面', () => {
  it.each(CHARACTER_IDS)('%s は、1回目と2回目の選択肢が2つずつあり、用意した表情を使う', (id) => {
    expect(demoScripts[id].map((turn) => turn.length)).toEqual([2, 2]);
    for (const emotion of [demoInitialEmotion[id], ...demoScripts[id].flat().map((c) => c.emotion)]) {
      expect(characters[id].emotions).toContain(emotion);
    }
  });

  it('購入を勧める言葉、恋愛を思わせる言葉、「コンパニオン」がない', () => {
    const forbidden = /課金|購入|クレジット|今だけ|寂し|さみし|彼女|彼氏|恋|好きだ|会いた|コンパニオン/;
    const texts = [...lines, ...CHARACTER_IDS.map((id) => demoSignupLabel(characters[id].name)), demoHtml];
    expect(texts.filter((t) => forbidden.test(t))).toEqual([]);
  });

  it('始める前の見出しと、登録すると AI が返事をする案内がある。入力する欄はない', () => {
    expect(demoHtml).toContain('<h2>見本の会話をためしてみる</h2>');
    expect(demoHtml).toContain('ここまでは、用意した見本の会話です。登録すると、あなたの言葉に、AI がその場で返事をします。');
    expect(demoHtml).not.toMatch(/<(input|textarea)/);
  });
});

// 直接 import すると、DOM の型がないテストの型チェックが画面のコードまで見て失敗するので、glob で読み込む
const loadLanding = Object.values(import.meta.glob('../web/pages/landing.ts'))[0]!;

class FakeElement {
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  listeners: (() => void)[] = [];
  textContent = '';
  className = '';
  type = '';
  src = '';
  hidden = false;
  append(...nodes: FakeElement[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = nodes;
  }
  addEventListener(_type: string, listener: () => void) {
    this.listeners.push(listener);
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  click() {
    for (const listener of this.listeners) listener();
  }
}

/** 画面の読み込みを再現する。landing.ts は読み込んだ時点で動く */
const openPage = async () => {
  const elements = new Map<string, FakeElement>();
  const get = (id: string) => {
    let el = elements.get(id);
    if (!el) elements.set(id, (el = new FakeElement()));
    return el;
  };
  const fetched: { url: string; body: unknown }[] = [];
  const saved = new Map<string, string>();
  const storage = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  };
  vi.stubGlobal('document', { getElementById: get, createElement: () => new FakeElement() });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('Image', FakeElement);
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: (k: string, v: string) => void saved.set(k, v) });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    fetched.push({ url, body: JSON.parse(init.body as string) });
    return new Response(null, { status: 204 });
  });
  vi.resetModules();
  await loadLanding();
  const spoken = () => get('demo-log').children.map((p) => p.children[1]!.textContent);
  const say = (index: number) => {
    get('demo-choices').children[index]!.click();
    vi.runAllTimers();
  };
  return { get, say, spoken, fetched, saved };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('見本の会話の画面', () => {
  it('2往復で終わり、件数の記録のほかは通信しない', async () => {
    const page = await openPage();
    expect(page.get('demo').hidden).toBe(false);
    expect(page.get('demo-static').hidden).toBe(true);
    expect(page.get('demo-end').hidden).toBe(true);

    page.say(1);
    page.say(0);
    const [first, second] = demoScripts.anego;
    expect(page.spoken()).toEqual([first[1].user, first[1].reply, second[0].user, second[0].reply]);
    expect(page.get('demo-face-image').src).toBe(`/media/characters/anego/${second[0].emotion}.webp`);
    expect(page.get('demo-choices').children).toEqual([]);
    expect(page.get('demo-end').hidden).toBe(false);
    expect(page.fetched).toEqual(
      ['lp_view', 'demo_start', 'demo_finish'].map((step) => ({ url: '/api/funnel', body: { step, source: null } })),
    );
  });

  it('返事を待つ間に相手を変えると、最初からやり直し、選んだ相手を登録ボタンで覚える', async () => {
    const page = await openPage();
    page.get('demo-choices').children[0]!.click();
    page.get('demo-pick-honne').click();
    vi.runAllTimers();

    expect(page.spoken()).toEqual([]);
    expect(page.get('demo-choices').children.map((b) => b.textContent)).toEqual(
      demoScripts.honne[0].map((c) => c.user),
    );
    expect(page.get('demo-signup').textContent).toBe('Kaoriと無料で話してみる');
    page.get('demo-signup').click();
    expect([...page.saved.values()]).toEqual(['honne']);
  });
});
