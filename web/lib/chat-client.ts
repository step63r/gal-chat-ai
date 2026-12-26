import type { CharacterId } from '../../src/config/characters';
import { type Emotion, isEmotion } from '../../src/config/expressions';
import type { StoredMessage } from './history';
import { readSse } from './sse';

// 会話 API（POST /api/chat、src/chat/route.ts）を呼ぶ。送る形は src/chat/input.ts の parseChatInput に合わせる

export type ChatResult =
  /** 返答を受け取り終えた。text が空なら履歴には残せない（sig もない） */
  | { kind: 'done'; text: string; sig?: string; stopReason: string; emotion?: Emotion }
  /** 出力の検査で差し止められた。途中まで表示した返答は捨てる */
  | { kind: 'blocked' }
  /** 返答の途中でエラーになった（busy / timeout / unavailable / interrupted） */
  | { kind: 'stream_error'; code: string }
  /** 返答が始まる前に断られた */
  | { kind: 'http_error'; status: number; error?: string }
  | { kind: 'network_error' };

export interface SendChatOptions {
  message: string;
  /** 話す相手。history はこのキャラとの会話に限る（署名の対象にキャラが入る） */
  character: CharacterId;
  history: StoredMessage[];
  /** 送信ごとの UUID。クレジット予約の冪等キーになる */
  requestId: string;
  onDelta: (text: string) => void;
  onEmotion?: (emotion: Emotion) => void;
  signal?: AbortSignal;
  fetchFn?: (input: string, init: RequestInit) => Promise<Response>;
}

const parseJson = (s: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(s);
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export const sendChat = async (opts: SendChatOptions): Promise<ChatResult> => {
  const fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
  let res: Response;
  try {
    res = await fetchFn('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: opts.requestId,
        message: opts.message,
        character: opts.character,
        history: opts.history.map(({ role, content, sig, emotion }) =>
          role === 'assistant' ? { role, content, sig, emotion } : { role, content },
        ),
      }),
      signal: opts.signal,
    });
  } catch {
    return { kind: 'network_error' };
  }

  if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream') || !res.body) {
    const body = parseJson(await res.text().catch(() => ''));
    return { kind: 'http_error', status: res.status, error: typeof body?.error === 'string' ? body.error : undefined };
  }

  let text = '';
  let emotion: Emotion | undefined;
  try {
    for await (const ev of readSse(res.body)) {
      const data = parseJson(ev.data);
      if (ev.event === 'delta' && typeof data?.text === 'string') {
        text += data.text;
        opts.onDelta(data.text);
      } else if (ev.event === 'emotion' && isEmotion(data?.emotion)) {
        emotion = data.emotion;
        opts.onEmotion?.(emotion);
      } else if (ev.event === 'done') {
        return {
          kind: 'done',
          text,
          emotion,
          sig: typeof data?.sig === 'string' ? data.sig : undefined,
          stopReason: typeof data?.stopReason === 'string' ? data.stopReason : 'other',
        };
      } else if (ev.event === 'error') {
        const code = typeof data?.code === 'string' ? data.code : 'unavailable';
        return code === 'blocked' ? { kind: 'blocked' } : { kind: 'stream_error', code };
      }
    }
  } catch {
    return { kind: 'stream_error', code: 'interrupted' };
  }
  // done も error も届かないまま切れた
  return { kind: 'stream_error', code: 'interrupted' };
};
