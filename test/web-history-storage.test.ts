import { describe, expect, it } from 'vitest';
import { createHistoryStore } from '../web/lib/history';
import { accountKeyFor, createRetention, isSameAccount } from '../web/lib/history-storage';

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
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
};

const setup = (account = 'a') => {
  const session = memoryStorage();
  const local = memoryStorage();
  const open = (who: string = account) => {
    const retention = createRetention({ session, local }, who);
    return { retention, history: createHistoryStore(retention.storage, retention.historyKey) };
  };
  return { session, local, open, ...open() };
};

describe('会話の履歴の保存先', () => {
  it('初期値はオフで、localStorage には何も書かない', () => {
    const { session, local, retention, history } = setup();
    history.appendTurn('u', 'a', 's');
    expect(retention.isKeep()).toBe(false);
    expect(local.data.size).toBe(0);
    expect(session.data.size).toBe(1);
  });

  it('オンにすると localStorage に移り、ブラウザを開き直しても残る', () => {
    const { session, local, retention, history, open } = setup();
    history.appendTurn('u1', 'a1', 's1');
    expect(retention.setKeep(true)).toBe(true);
    history.appendTurn('u2', 'a2', 's2');
    expect(session.data.size).toBe(0);

    session.data.clear();
    expect(open().history.load()).toHaveLength(4);
    expect(local.data.has(retention.historyKey)).toBe(true);
  });

  it('オフにすると sessionStorage に戻り、localStorage に本文を残さない', () => {
    const { session, local, retention, history } = setup();
    retention.setKeep(true);
    history.appendTurn('u', 'a', 's');
    expect(retention.setKeep(false)).toBe(true);
    expect(local.data.size).toBe(0);
    expect(session.data.has(retention.historyKey)).toBe(true);
    expect(history.load()).toHaveLength(2);
  });

  it('移し先に書けないときは切り替えず、履歴も失わない', () => {
    const { local, retention, history } = setup();
    history.appendTurn('u', 'a', 's');
    local.state.full = true;
    expect(retention.setKeep(true)).toBe(false);
    expect(retention.isKeep()).toBe(false);
    expect(history.load()).toHaveLength(2);
  });

  it('すでにオンのときにオンにしても、残した履歴を上書きしない', () => {
    const { session, retention, history } = setup();
    retention.setKeep(true);
    history.appendTurn('new', 'a', 's');
    // 別のタブに残っていた古い内容
    session.data.set(retention.historyKey, '[]');
    expect(retention.setKeep(true)).toBe(true);
    expect(history.load()).toHaveLength(2);
  });

  it('消したあとにオフにしても、別のタブの古い内容は復活しない', () => {
    const { session, retention, history } = setup();
    retention.setKeep(true);
    session.data.set(retention.historyKey, JSON.stringify([{ role: 'user', content: 'old' }]));
    retention.setKeep(false);
    expect(history.load()).toEqual([]);
  });

  it('アカウントが違えば、履歴も設定も別になる', () => {
    const { retention, history, open } = setup('a');
    retention.setKeep(true);
    history.appendTurn('u', 'a', 's');
    const other = open('b');
    expect(other.retention.isKeep()).toBe(false);
    expect(other.history.load()).toEqual([]);
    other.history.clear();
    expect(history.load()).toHaveLength(2);
  });

  it('全消去は両方の保存先から消し、設定は残す', () => {
    const { session, local, retention, history } = setup();
    retention.setKeep(true);
    history.appendTurn('u', 'a', 's');
    session.data.set(retention.historyKey, '[]');
    retention.clearAll();
    expect(session.data.has(retention.historyKey)).toBe(false);
    expect(local.data.has(retention.historyKey)).toBe(false);
    expect(retention.isKeep()).toBe(true);
  });

  it('アカウントのキーは同じメールアドレスで同じになり、アドレスそのものを含まない', async () => {
    const key = await accountKeyFor('someone@example.com');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await accountKeyFor('someone@example.com')).toBe(key);
    expect(await accountKeyFor('other@example.com')).not.toBe(key);
  });
});

describe('isSameAccount', () => {
  const email = 'a@example.com';

  it('同じアカウントなら true', async () => {
    expect(await isSameAccount(async () => ({ email }), email)).toBe(true);
  });

  it.each([
    ['別のアカウント', async () => ({ email: 'b@example.com' })],
    ['ログアウト済み', async () => null],
    [
      '取得に失敗',
      async () => {
        throw new Error('network');
      },
    ],
  ])('%sなら false', async (_, fetchMe) => {
    expect(await isSameAccount(fetchMe, email)).toBe(false);
  });
});
