import { describe, expect, it } from 'vitest';
import { chatLimits } from '../src/config/llm';
import { MAX_STORED_TURNS, createHistoryStore } from '../web/lib/history';

const memoryStorage = (opts: { maxBytes?: number } = {}) => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (opts.maxBytes !== undefined && v.length > opts.maxBytes) throw new Error('QuotaExceededError');
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
};

describe('createHistoryStore', () => {
  it('署名つきの往復を保存し、読み直せる', () => {
    const storage = memoryStorage();
    const store = createHistoryStore(storage);
    store.appendTurn('やっほー', 'おつ〜', 'sig1');
    expect(createHistoryStore(storage).load()).toEqual([
      { role: 'user', content: 'やっほー' },
      { role: 'assistant', content: 'おつ〜', sig: 'sig1' },
    ]);
  });

  it('壊れた値・交互になっていない値・署名のない返答は捨てて、空の履歴にする', () => {
    for (const bad of [
      '{not json',
      JSON.stringify({ role: 'user' }),
      JSON.stringify([{ role: 'user', content: 'a' }]),
      JSON.stringify([
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
      ]),
      JSON.stringify([
        { role: 'assistant', content: 'b', sig: 's' },
        { role: 'user', content: 'a' },
      ]),
    ]) {
      const storage = memoryStorage();
      storage.setItem('chat:v1', bad);
      expect(createHistoryStore(storage).load()).toEqual([]);
      expect(storage.data.has('chat:v1')).toBe(false);
    }
  });

  it('保存する往復の数に上限があり、古い往復から捨てる', () => {
    const store = createHistoryStore(memoryStorage());
    for (let i = 0; i < MAX_STORED_TURNS + 3; i++) store.appendTurn(`u${i}`, `a${i}`, `s${i}`);
    const messages = store.load();
    expect(messages).toHaveLength(MAX_STORED_TURNS * 2);
    expect(messages[0]).toEqual({ role: 'user', content: 'u3' });
  });

  it('容量の上限に当たったら、古い往復を捨てて保存する', () => {
    const store = createHistoryStore(memoryStorage({ maxBytes: 300 }));
    for (let i = 0; i < 10; i++) store.appendTurn(`u${i}`.padEnd(30, 'x'), `a${i}`.padEnd(30, 'y'), `s${i}`);
    const messages = store.load();
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.at(-1)).toMatchObject({ content: 'a9'.padEnd(30, 'y') });
  });

  it('forRequest は件数の上限に収まるよう、新しい往復から組のまま取る', () => {
    const store = createHistoryStore(memoryStorage());
    const turns = chatLimits.maxHistoryMessages / 2 + 5;
    for (let i = 0; i < turns; i++) store.appendTurn(`u${i}`, `a${i}`, `s${i}`);
    const sent = store.forRequest();
    expect(sent).toHaveLength(chatLimits.maxHistoryMessages);
    expect(sent[0]).toEqual({ role: 'user', content: `u${turns - chatLimits.maxHistoryMessages / 2}` });
    expect(sent.at(-1)).toEqual({ role: 'assistant', content: `a${turns - 1}`, sig: `s${turns - 1}` });
  });

  it('forRequest は合計文字数の上限を超えない', () => {
    const store = createHistoryStore(memoryStorage());
    const long = 'あ'.repeat(1500);
    for (let i = 0; i < 6; i++) store.appendTurn(`${i}${long}`, `${i}${long}`, `s${i}`);
    const sent = store.forRequest();
    const chars = sent.reduce((sum, m) => sum + m.content.length, 0);
    expect(chars).toBeLessThanOrEqual(chatLimits.maxHistoryChars);
    expect(sent.length % 2).toBe(0);
    // 1往復は約3,000文字なので、8,000文字には2往復まで入る
    expect(sent).toHaveLength(4);
    expect(sent[0]?.role).toBe('user');
    expect(sent[0]?.content.startsWith('4')).toBe(true);
  });

  it('1往復だけで上限を超えるなら、何も送らない', () => {
    const store = createHistoryStore(memoryStorage());
    store.appendTurn('あ'.repeat(chatLimits.maxHistoryChars), 'い', 's');
    expect(store.forRequest()).toEqual([]);
  });

  it('clear で消える', () => {
    const storage = memoryStorage();
    const store = createHistoryStore(storage);
    store.appendTurn('a', 'b', 's');
    store.clear();
    expect(store.load()).toEqual([]);
    expect(storage.data.size).toBe(0);
  });
});
