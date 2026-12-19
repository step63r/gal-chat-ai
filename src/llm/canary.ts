/**
 * ストリーミング出力にカナリア文字列が含まれないかを監視する。
 * カナリアはチャンクの境界をまたいで届くことがあるため、末尾の (カナリア長 - 1) 文字は
 * 次のチャンクが来るまでクライアントに流さずに保留する。
 */
export interface CanaryGuard {
  /** 新しいチャンクを受け取り、クライアントに流してよい部分を返す。漏洩を検知したら leaked: true */
  push(chunk: string): { emit: string; leaked: boolean };
  /** ストリーム終了時に保留分を返す */
  flush(): string;
}

export const createCanaryGuard = (canary: string): CanaryGuard => {
  if (canary.length === 0) throw new Error('canary must not be empty');
  const holdback = canary.length - 1;
  let pending = '';
  let leaked = false;

  return {
    push(chunk) {
      if (leaked) return { emit: '', leaked: true };
      pending += chunk;
      if (pending.includes(canary)) {
        leaked = true;
        pending = '';
        return { emit: '', leaked: true };
      }
      const cut = Math.max(0, pending.length - holdback);
      const emit = pending.slice(0, cut);
      pending = pending.slice(cut);
      return { emit, leaked: false };
    },
    flush() {
      if (leaked) return '';
      const rest = pending;
      pending = '';
      return rest;
    },
  };
};
