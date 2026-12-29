import { CHARACTER_IDS, type CharacterId, DEFAULT_CHARACTER } from '../../src/config/characters';

// 会話の履歴の保存先（docs/design/m13-history-retention.md）。
// 既定は sessionStorage。利用者が「この端末に会話を残す」を選んだアカウントだけ localStorage に置く

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** キーを分けるためだけの値。秘匿の効果は期待しない（本文そのものが平文で置かれるため） */
export const accountKeyFor = async (email: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

export const createRetention = (
  storages: { session: StorageLike; local: StorageLike },
  account: string,
  character: CharacterId = DEFAULT_CHARACTER,
) => {
  const { session, local } = storages;
  const keyOf = (id: CharacterId) => `chat:v1:${account}:${id}`;
  const historyKey = keyOf(character);
  const historyKeys = CHARACTER_IDS.map(keyOf);
  // キャラで分ける前のキー。署名の形式が違うので送れない
  const legacyKey = `chat:v1:${account}`;
  const keepKey = `chat:keep:${account}`;
  const keepAskedKey = `chat:keep-asked:${account}`;

  // 別のタブでの切り替えに従うため、値はキャッシュせず毎回読む
  const isKeep = (): boolean => {
    try {
      return local.getItem(keepKey) === '1';
    } catch {
      return false;
    }
  };
  const target = () => (isKeep() ? local : session);

  const tryRemove = (storage: StorageLike, key: string) => {
    try {
      storage.removeItem(key);
    } catch {
      // 使えない保存領域には、消すものもない
    }
  };

  const removeFromBoth = (keys: string[]) => {
    for (const key of keys) {
      tryRemove(session, key);
      tryRemove(local, key);
    }
  };

  const storage: StorageLike = {
    getItem: (k) => target().getItem(k),
    setItem: (k, v) => target().setItem(k, v),
    removeItem: (k) => target().removeItem(k),
  };

  return {
    historyKey,
    /** createHistoryStore に渡す。保存先は操作のたびに選ぶ */
    storage,
    isKeep,

    /** 会話を残すかを、このアカウントに聞き終えたか。読めない端末では設定も変えられないので、聞かない */
    wasKeepAsked(): boolean {
      try {
        return local.getItem(keepAskedKey) !== null;
      } catch {
        return true;
      }
    },

    markKeepAsked() {
      try {
        local.setItem(keepAskedKey, '1');
      } catch {
        // 覚えられなければ、次の機会にもう一度聞くことになる
      }
    },

    /** 切り替えて全キャラの履歴を移す。移せなければ何も変えずに false */
    setKeep(keep: boolean): boolean {
      // すでに同じ設定なら移さない（別のタブで切り替えたあと、古い内容で上書きしないため）
      if (isKeep() === keep) return true;
      const from = keep ? session : local;
      const to = keep ? local : session;
      try {
        for (const key of historyKeys) {
          const raw = from.getItem(key);
          // 移し元が空なら、移し先の古い内容が復活しないように消す
          if (raw === null) to.removeItem(key);
          else to.setItem(key, raw);
        }
        if (keep) local.setItem(keepKey, '1');
        else local.removeItem(keepKey);
      } catch {
        // 移し元はまだ消していないので、途中まで書いた分を消せば元の状態に戻る
        for (const key of historyKeys) tryRemove(to, key);
        return false;
      }
      for (const key of historyKeys) tryRemove(from, key);
      return true;
    },

    /** 今のキャラの履歴を、両方の保存先から消す */
    clearCurrent() {
      removeFromBoth([historyKey]);
    },

    /** 全キャラの履歴を、両方の保存先から消す。設定は残す */
    clearAll() {
      removeFromBoth([...historyKeys, legacyKey]);
    },

    /** 使えないまま、相談の内容を端末に残さない */
    removeLegacy() {
      removeFromBoth([legacyKey]);
    },
  };
};

export type Retention = ReturnType<typeof createRetention>;

/**
 * 画面を開いたときと同じアカウントでログインしているか。別のタブでログインし直すと Cookie が入れ替わるので、
 * 履歴を保存する前と消す前に確かめる。確かめられないときは false（保存も削除もしない側に倒す）
 */
export const isSameAccount = async (
  fetchMe: () => Promise<{ email: string } | null>,
  email: string,
): Promise<boolean> => {
  try {
    return (await fetchMe())?.email === email;
  } catch {
    return false;
  }
};
