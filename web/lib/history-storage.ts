// 会話の履歴の保存先（docs/design/m13-history-retention.md）。
// 既定は sessionStorage。利用者が「この端末に会話を残す」を選んだアカウントだけ localStorage に置く

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** キーを分けるためだけの値。秘匿の効果は期待しない（本文そのものが平文で置かれるため） */
export const accountKeyFor = async (email: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

export const createRetention = (storages: { session: StorageLike; local: StorageLike }, account: string) => {
  const { session, local } = storages;
  const historyKey = `chat:v1:${account}`;
  const keepKey = `chat:keep:${account}`;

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

    /** 切り替えて履歴を移す。移せなければ何も変えずに false */
    setKeep(keep: boolean): boolean {
      // すでに同じ設定なら移さない（別のタブで切り替えたあと、古い内容で上書きしないため）
      if (isKeep() === keep) return true;
      const from = keep ? session : local;
      const to = keep ? local : session;
      try {
        const raw = from.getItem(historyKey);
        // 移し元が空なら、移し先の古い内容が復活しないように消す
        if (raw === null) to.removeItem(historyKey);
        else to.setItem(historyKey, raw);
        if (keep) local.setItem(keepKey, '1');
        else local.removeItem(keepKey);
      } catch {
        if (keep) tryRemove(local, historyKey);
        return false;
      }
      tryRemove(from, historyKey);
      return true;
    },

    /** 両方の保存先から履歴を消す。設定は残す */
    clearAll() {
      tryRemove(session, historyKey);
      tryRemove(local, historyKey);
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
