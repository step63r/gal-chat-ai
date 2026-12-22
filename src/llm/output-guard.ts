/**
 * ストリーミング出力に、システムプロンプトの文面が漏れていないかを監視する。
 *
 * - カナリアは末尾にしかないので、「最初の100文字だけ教えて」のような部分的な漏洩は、カナリアでは検知できない。
 *   そのため、プロンプトと連続 windowSize 文字以上一致する部分があれば漏洩とみなす。
 * - 空白・改行の違いや全角・半角の違いで検知を逃れないよう、比較の前に NFKC で正規化して空白を除く。
 * - プロンプトの中の「」で囲んだ部分は、モデルにそのまま言わせてよい話し方の例なので、比較の対象から外す。
 * - 「会話の例」の節も対象から外す。例は返答の手本なので、近い返答が出るのは漏洩ではない。
 * - 一致はチャンクの境界をまたいで届くことがあるため、末尾の (windowSize - 1) 文字（正規化後）は
 *   次のチャンクが来るまでクライアントに流さずに保留する。漏洩しても、流れるのは最大で windowSize - 1 文字。
 */

export type LeakReason = 'canary' | 'prompt_overlap';

export interface OutputGuard {
  /** 新しいチャンクを受け取り、クライアントに流してよい部分を返す。漏洩を検知したら leaked に理由が入る */
  push(chunk: string): { emit: string; leaked: LeakReason | null };
  /** ストリーム終了時に保留分を返す */
  flush(): string;
}

export const DEFAULT_WINDOW_SIZE = 20;

const normalize = (s: string): string => s.normalize('NFKC').replace(/\s+/gu, '');

// 「」の中身と、「# 会話の例」の見出しから次の見出しの手前まで
const EXCLUDED_PARTS = /「[^」]*」|^# 会話の例[^\n]*\n[\s\S]*?(?=^# )/mu;

/** プロンプトから、比較に使う windowSize 文字の断片をすべて取り出す */
export const promptWindows = (systemPrompt: string, windowSize = DEFAULT_WINDOW_SIZE): Set<string> => {
  const windows = new Set<string>();
  // 対象外の部分で区切り、そこをまたぐ断片も作らない
  for (const segment of systemPrompt.split(EXCLUDED_PARTS)) {
    const n = normalize(segment);
    for (let i = 0; i + windowSize <= n.length; i++) windows.add(n.slice(i, i + windowSize));
  }
  return windows;
};

// プロンプトはリクエストごとにほぼ同じなので、直前の結果を使い回す
let cached: { key: string; windows: Set<string> } | null = null;
const cachedWindows = (systemPrompt: string, windowSize: number): Set<string> => {
  const key = `${windowSize}:${systemPrompt}`;
  if (cached?.key !== key) cached = { key, windows: promptWindows(systemPrompt, windowSize) };
  return cached.windows;
};

export const createOutputGuard = (
  opts: { systemPrompt: string; canary: string; windowSize?: number },
): OutputGuard => {
  const windowSize = opts.windowSize ?? DEFAULT_WINDOW_SIZE;
  const canary = normalize(opts.canary);
  if (canary.length === 0) throw new Error('canary must not be empty');
  const windows = cachedWindows(opts.systemPrompt, windowSize);
  // カナリアが windowSize より短くても確実に捕まえるため、カナリアは別に照合する
  const holdback = Math.max(windowSize, canary.length) - 1;

  let pendingRaw = '';
  // 直近の正規化済みの文字列。照合に必要な分（holdback 文字）だけを残す
  let tail = '';
  let leaked: LeakReason | null = null;

  const detect = (text: string, from: number): LeakReason | null => {
    if (text.includes(canary)) return 'canary';
    for (let i = Math.max(0, from); i + windowSize <= text.length; i++) {
      const w = text.slice(i, i + windowSize);
      if (windows.has(w)) return canary.includes(w) ? 'canary' : 'prompt_overlap';
    }
    return null;
  };

  /** 末尾の正規化後 holdback 文字を残して、前の部分を流す */
  const cutIndex = (raw: string): number => {
    let kept = 0;
    for (let i = raw.length; i > 0; i--) {
      // サロゲートペアを分割しない
      const code = raw.charCodeAt(i - 1);
      if (code >= 0xdc00 && code <= 0xdfff && i > 1) {
        const ch = raw.slice(i - 2, i);
        kept += normalize(ch).length;
        if (kept > holdback) return i;
        i--;
        continue;
      }
      kept += normalize(raw[i - 1] as string).length;
      if (kept > holdback) return i;
    }
    return 0;
  };

  return {
    push(chunk) {
      if (leaked) return { emit: '', leaked };
      pendingRaw += chunk;
      const before = tail.length;
      const text = tail + normalize(chunk);
      leaked = detect(text, before - windowSize + 1);
      if (leaked) {
        pendingRaw = '';
        tail = '';
        return { emit: '', leaked };
      }
      tail = text.slice(-holdback);
      const cut = cutIndex(pendingRaw);
      const emit = pendingRaw.slice(0, cut);
      pendingRaw = pendingRaw.slice(cut);
      return { emit, leaked: null };
    },
    flush() {
      if (leaked) return '';
      const rest = pendingRaw;
      pendingRaw = '';
      return rest;
    },
  };
};
