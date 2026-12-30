import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHARACTER_IDS, characters, stageAlt } from '../src/config/characters';
import { EMOTIONS } from '../src/config/expressions';
import { resolveCharacter, saveCharacter } from '../web/lib/character-choice';
import { FADE_MS, createExpressionView } from '../web/lib/expression';
import { faceParts } from '../web/lib/face-motion';
import { createHistoryStore } from '../web/lib/history';
import { createRetention } from '../web/lib/history-storage';

// 使うのは名前だけ
const images = Object.keys(import.meta.glob('../public/media/**/*.webp', { query: '?raw', import: 'default', eager: true }));

const memoryStorage = () => {
  const data = new Map<string, string>();
  // この回数だけ書いたら、容量の上限に当たる
  const state = { writesLeft: Infinity };
  return {
    data,
    state,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.writesLeft <= 0) throw new Error('QuotaExceededError');
      state.writesLeft--;
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
};

describe('キャラごとの履歴', () => {
  const setup = () => {
    const session = memoryStorage();
    const local = memoryStorage();
    const open = (id: (typeof CHARACTER_IDS)[number]) => {
      const retention = createRetention({ session, local }, 'acct', id);
      return { retention, history: createHistoryStore(retention.storage, retention.historyKey) };
    };
    const fill = () => {
      for (const id of CHARACTER_IDS) open(id).history.appendTurn(`u-${id}`, `a-${id}`, `s-${id}`);
    };
    const contents = () => CHARACTER_IDS.map((id) => open(id).history.load()[0]?.content);
    return { session, local, open, fill, contents };
  };
  const all = ['u-anego', 'u-downer', 'u-honne'];

  it('キャラごとに別のキーに分かれる', () => {
    const { session, fill, contents } = setup();
    fill();
    expect([...session.data.keys()].sort()).toEqual(['chat:v1:acct:anego', 'chat:v1:acct:downer', 'chat:v1:acct:honne']);
    expect(contents()).toEqual(all);
  });

  it('設定を切り替えると、3人分が移る', () => {
    const { session, local, open, fill, contents } = setup();
    fill();
    expect(open('downer').retention.setKeep(true)).toBe(true);
    expect(session.data.size).toBe(0);
    expect(contents()).toEqual(all);
    expect(open('honne').retention.setKeep(false)).toBe(true);
    expect(local.data.size).toBe(0);
    expect(contents()).toEqual(all);
  });

  it.each([0, 1, 2, 3])('端末に残す切り替えで %i 件書いたあとに失敗しても、何も失わず、残りもしない', (writes) => {
    const { local, open, fill, contents } = setup();
    fill();
    local.state.writesLeft = writes;
    expect(open('anego').retention.setKeep(true)).toBe(false);
    expect(open('anego').retention.isKeep()).toBe(false);
    expect(local.data.size).toBe(0);
    expect(contents()).toEqual(all);
  });

  it.each([0, 1, 2])('タブへ戻す切り替えで %i 件書いたあとに失敗しても、何も失わず、設定も変わらない', (writes) => {
    const { session, open, fill, contents } = setup();
    open('anego').retention.setKeep(true);
    fill();
    session.state.writesLeft = writes;
    expect(open('anego').retention.setKeep(false)).toBe(false);
    expect(open('anego').retention.isKeep()).toBe(true);
    expect(session.data.size).toBe(0);
    expect(contents()).toEqual(all);
  });

  it('「会話を消す」は、今のキャラの分だけを消す', () => {
    const { open, fill, contents } = setup();
    fill();
    open('downer').retention.clearCurrent();
    expect(contents()).toEqual(['u-anego', undefined, 'u-honne']);
  });

  it('ログアウトでは、3人分と古いキーを両方の保存先から消す', () => {
    const { session, local, open, fill } = setup();
    for (const storage of [session, local]) {
      storage.data.set('chat:v1:acct', '[]');
      for (const id of CHARACTER_IDS) storage.data.set(`chat:v1:acct:${id}`, '[]');
    }
    fill();
    // 会話画面以外のメニューは、キャラを指定せずに作る
    createRetention({ session, local }, 'acct').clearAll();
    expect(session.data.size).toBe(0);
    expect(local.data.size).toBe(0);
    expect(open('anego').history.load()).toEqual([]);
  });

  it('古いキーだけを消しても、今の会話は残る', () => {
    const { session, local, open, fill, contents } = setup();
    fill();
    session.data.set('chat:v1:acct', '[]');
    local.data.set('chat:v1:acct', '[]');
    open('anego').retention.removeLegacy();
    expect(session.data.has('chat:v1:acct')).toBe(false);
    expect(local.data.has('chat:v1:acct')).toBe(false);
    expect(contents()).toEqual(all);
  });
});

describe('話す相手の決め方', () => {
  const stored = (value: string | null) => {
    const storage = memoryStorage();
    if (value !== null) storage.data.set('chat:character', value);
    return () => storage;
  };

  it('URL の指定を、端末に覚えた値より優先する', () => {
    expect(resolveCharacter('?character=honne', stored('downer'))).toBe('honne');
    expect(resolveCharacter('', stored('downer'))).toBe('downer');
  });

  it.each(['', '?character=', '?character=__proto__', '?character=ANEGO', '?character=unknown'])(
    'URL の指定が不正（%s）なら使わない',
    (search) => {
      expect(resolveCharacter(search, stored('downer'))).toBe('downer');
      expect(resolveCharacter(search, stored(null))).toBeNull();
    },
  );

  it.each(['', '__proto__', 'constructor', 'unknown'])('端末の値が不正（%s）なら使わない', (value) => {
    expect(resolveCharacter('', stored(value))).toBeNull();
  });

  it('保存した相手を読み戻せる', () => {
    const storage = stored(null);
    saveCharacter('honne', storage);
    expect(resolveCharacter('', storage)).toBe('honne');
  });

  it('端末に保存できなくても、例外にしない', () => {
    const unavailable = () => {
      throw new Error('SecurityError');
    };
    expect(resolveCharacter('', unavailable)).toBeNull();
    expect(resolveCharacter('?character=downer', unavailable)).toBe('downer');
    expect(() => saveCharacter('downer', unavailable)).not.toThrow();
  });
});

describe('立ち絵が1枚のキャラ', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('用意のない表情は neutral のままで、ない画像を読みに行かない', async () => {
    const requested: string[] = [];
    const image = (className: string) => {
      let current = '';
      return {
        className,
        offsetWidth: 0,
        decode: async () => {},
        get src() {
          return current;
        },
        set src(value: string) {
          current = value;
          requested.push(value);
        },
      };
    };
    const [first, second, eyes, mouth] = [image('stage-image is-front'), image(''), image(''), image('')];
    const view = createExpressionView({
      first,
      second,
      eyes,
      mouth,
      preload: (s) => requested.push(s),
      character: { ...characters.downer, emotions: ['neutral'] },
    });
    view.setMotionEnabled(true);
    await view.show('laugh');
    await view.show('neutral');
    view.speak(50);
    await vi.advanceTimersByTimeAsync(FADE_MS + 10_000);
    expect([...new Set(requested)].sort()).toEqual(
      ['neutral.eyes-closed', 'neutral.mouth-open', 'neutral'].map((n) => `/media/characters/downer/${n}.webp`),
    );
    expect(second.src).toBe('');
  });
});

describe('表情差分のあるキャラ', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['downer', 'honne'] as const)('%s は8表情すべてで自分の画像に変わり、ない画像を読みに行かない', async (id) => {
    const requested: string[] = [];
    const image = (className: string) => {
      let current = '';
      return {
        className,
        offsetWidth: 0,
        decode: async () => {},
        get src() {
          return current;
        },
        set src(value: string) {
          current = value;
          requested.push(value);
        },
      };
    };
    const [first, second, eyes, mouth] = [image('stage-image is-front'), image(''), image(''), image('')];
    const view = createExpressionView({
      first,
      second,
      eyes,
      mouth,
      preload: (s) => requested.push(s),
      character: characters[id],
    });
    const front = () => [first, second].find((i) => i.className.includes('is-front'))?.src;
    // neutral は最初から出ている扱いで切り替わらないので、最後に戻す
    for (const emotion of [...EMOTIONS.filter((x) => x !== 'neutral'), 'neutral' as const]) {
      await view.show(emotion);
      expect(front(), emotion).toBe(`/media/characters/${id}/${emotion}.webp`);
      await vi.advanceTimersByTimeAsync(FADE_MS);
    }
    for (const src of requested) expect(images).toContain(`../public${src}`);
  });
});

describe('キャラの画像', () => {
  it.each(CHARACTER_IDS)('%s の設定にある画像がすべてある', (id) => {
    const { mediaPath, emotions, openMouth } = characters[id];
    expect(emotions).toContain('neutral');
    for (const emotion of emotions) {
      expect(EMOTIONS).toContain(emotion);
      const { eyes, mouth } = faceParts(emotion, openMouth);
      for (const name of [emotion, `${emotion}.${eyes}`, `${emotion}.${mouth}`]) expect(images).toContain(`../public${mediaPath}/${name}.webp`);
    }
  });
});

describe('キャラの名前と説明文', () => {
  const names = { anego: 'Natsuna', downer: 'Mio', honne: 'Kaori' };

  it.each(CHARACTER_IDS)('%s の名前と、1文の説明文がある', (id) => {
    const { name, description } = characters[id];
    expect(name).toBe(names[id]);
    expect(description).toMatch(/^[^。]+。$/);
  });

  it.each(CHARACTER_IDS)('%s の立ち絵の alt に、AI であること、名前、説明文が入る', (id) => {
    const { name, description } = characters[id];
    expect(stageAlt(characters[id])).toBe(`AI コンパニオン「${name}」のイラスト。${description}`);
  });

  it('会話画面は、立ち絵の alt をこの形で入れる', () => {
    const [page] = Object.values(import.meta.glob('../web/pages/chat.ts', { query: '?raw', import: 'default', eager: true }));
    expect(page).toContain('stageFirst.alt = stageAlt(character);');
  });
});

describe('画面のコードとプロンプトの分離', () => {
  const sources = {
    ...import.meta.glob('../web/**/*.ts', { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
  } as Record<string, string>;
  const roots = Object.keys(sources).filter((f) => f.startsWith('../web/') || f === '../src/config/characters.ts');

  const resolve = (from: string, specifier: string) =>
    new URL(specifier, `file:///root/test/${from}`).pathname.replace('/root/', '../');

  it('web/ と characters.ts の import をたどっても、プロンプトのファイルに届かない', () => {
    expect(roots).toContain('../src/config/characters.ts');
    const seen = new Set(roots);
    const offenders: string[] = [];
    for (const file of seen) {
      for (const [, specifier] of sources[file]!.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
        const target = resolve(file, specifier!);
        const found = [target, `${target}.ts`, `${target}/index.ts`].find((c) => c in sources);
        if (target.includes('/prompts/') || found === '../src/chat/prompt.ts') offenders.push(`${file} -> ${specifier}`);
        // 解決できない import があると、そこから先を確かめられない
        else if (!found) offenders.push(`${file} -> ${specifier}（解決できない）`);
        else seen.add(found);
      }
    }
    expect(offenders).toEqual([]);
    expect(seen).toContain('../src/config/expressions.ts');
  });
});
