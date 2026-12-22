import type { Emotion } from '../../src/config/expressions';
import { chatLimits } from '../../src/config/llm';

// 会話の履歴。サーバは本文を保存しないので、ブラウザが持って毎回送る（署名つき、CLAUDE.md 5.3）。
// sessionStorage に置くのは、再読み込みでは消えず、タブを閉じれば消えるようにするため
// （悩み相談の内容を、共用の端末に残し続けない。docs/design/m8-ui.md 3章）

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  /** assistant 発言にだけ付く、サーバの署名 */
  sig?: string;
  /** assistant 発言の表情。再読み込みのあとの表示と、次の送信に使う */
  emotion?: Emotion;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const STORAGE_KEY = 'chat:v1';
// 画面に残す往復の数。送るのは forRequest() で切り詰めた分だけなので、これは表示と容量のための上限
export const MAX_STORED_TURNS = 50;

const isMessage = (v: unknown, role: 'user' | 'assistant'): v is StoredMessage => {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return (
    m.role === role &&
    typeof m.content === 'string' &&
    m.content.length > 0 &&
    (role === 'user' || (typeof m.sig === 'string' && m.sig.length > 0))
  );
};

export const createHistoryStore = (storage: StorageLike, key: string = STORAGE_KEY) => {
  // user と assistant が交互に並び、assistant には署名がある形だけを受け入れる（壊れていたら捨てる）
  const load = (): StoredMessage[] => {
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.length % 2 === 0 &&
        parsed.every((m, i) => isMessage(m, i % 2 === 0 ? 'user' : 'assistant'))
      ) {
        return parsed as StoredMessage[];
      }
    } catch {
      // 読めない値は捨てる
    }
    storage.removeItem(key);
    return [];
  };

  const save = (messages: StoredMessage[]) => {
    let rest = messages;
    // 容量の上限に当たったら、古い往復から捨てて入れ直す
    while (rest.length > 0) {
      try {
        storage.setItem(key, JSON.stringify(rest));
        return;
      } catch {
        rest = rest.slice(2);
      }
    }
    storage.removeItem(key);
  };

  return {
    load,

    /** 署名つきの往復だけを残す（署名のない返答は、次のリクエストで送れないため） */
    appendTurn(userText: string, reply: string, sig: string, emotion?: Emotion) {
      const messages = [
        ...load(),
        { role: 'user', content: userText },
        { role: 'assistant', content: reply, sig, emotion },
      ] satisfies StoredMessage[];
      save(messages.slice(-MAX_STORED_TURNS * 2));
    },

    /**
     * サーバに送る履歴。サーバの上限（件数と合計文字数）に収まるよう、新しい往復から順に、組のまま取る。
     * 超えた分はサーバでも切り捨てられるが、送る量を減らしておく
     */
    forRequest(): StoredMessage[] {
      const messages = load();
      let start = messages.length;
      let chars = 0;
      while (start >= 2) {
        const u = messages[start - 2] as StoredMessage;
        const a = messages[start - 1] as StoredMessage;
        const nextChars = chars + u.content.length + a.content.length;
        if (messages.length - (start - 2) > chatLimits.maxHistoryMessages || nextChars > chatLimits.maxHistoryChars) {
          break;
        }
        chars = nextChars;
        start -= 2;
      }
      return messages.slice(start);
    },

    clear() {
      storage.removeItem(key);
    },
  };
};

export type HistoryStore = ReturnType<typeof createHistoryStore>;
