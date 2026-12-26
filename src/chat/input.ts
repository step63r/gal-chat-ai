import { type CharacterId, isCharacterId } from '../config/characters';
import { type Emotion, isEmotion } from '../config/expressions';
import { chatLimits } from '../config/llm';
import type { ChatTurn } from '../llm/types';

export type InputError =
  | 'invalid_body'
  | 'empty_message'
  | 'message_too_long'
  | 'invalid_history'
  | 'history_too_large'
  | 'invalid_request_id'
  | 'invalid_character';

/** 履歴の1件。emotion は assistant の表情で、一覧にある値だけが入る */
export type HistoryTurn = ChatTurn & { emotion?: Emotion };

export type ParseResult =
  | {
      ok: true;
      /** クライアントが送信ごとに生成する UUID。クレジット予約の冪等キーになる */
      requestId: string;
      message: string;
      /** 話す相手。省略されたら持たない */
      character?: CharacterId;
      history: HistoryTurn[];
      /** history の往復ごと（i 番目の user と assistant の組）の署名。検証は呼び出し側で行う */
      signatures: string[];
    }
  | { ok: false; error: InputError };

// 改行とタブ以外の制御文字を除く。表示崩れや、ログ・画面側での予期しない解釈を避けるため
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** 入力の正規化。署名の対象もこの形にそろえるので、署名する側と検証する側で必ず同じ関数を使う */
export const canonicalize = (s: string): string => s.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').trim();

const MAX_SIGNATURE_LENGTH = 128;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * クライアントから届いた本文を検証する。
 * 履歴は user で始まり assistant で終わる交互の並びに限る（このあと今回の user 入力を足すため）。
 */
export const parseChatInput = (body: unknown): ParseResult => {
  if (!isRecord(body) || typeof body.message !== 'string') return { ok: false, error: 'invalid_body' };
  if (typeof body.requestId !== 'string' || !UUID.test(body.requestId)) return { ok: false, error: 'invalid_request_id' };
  const requestId = body.requestId.toLowerCase();
  const { character } = body;
  if (character !== undefined && !isCharacterId(character)) return { ok: false, error: 'invalid_character' };

  const message = canonicalize(body.message);
  if (message.length === 0) return { ok: false, error: 'empty_message' };
  if (message.length > chatLimits.maxInputChars) return { ok: false, error: 'message_too_long' };

  const rawHistory = body.history ?? [];
  if (!Array.isArray(rawHistory)) return { ok: false, error: 'invalid_history' };
  if (rawHistory.length > chatLimits.maxHistoryItemsAccepted) return { ok: false, error: 'history_too_large' };

  const history: HistoryTurn[] = [];
  const signatures: string[] = [];
  for (const [i, item] of rawHistory.entries()) {
    if (!isRecord(item) || typeof item.content !== 'string') return { ok: false, error: 'invalid_history' };
    const expectedRole = i % 2 === 0 ? 'user' : 'assistant';
    if (item.role !== expectedRole) return { ok: false, error: 'invalid_history' };
    const content = canonicalize(item.content);
    if (content.length === 0) return { ok: false, error: 'invalid_history' };
    if (content.length > chatLimits.maxHistoryItemChars) return { ok: false, error: 'history_too_large' };
    if (expectedRole === 'assistant') {
      if (typeof item.sig !== 'string' || item.sig.length === 0 || item.sig.length > MAX_SIGNATURE_LENGTH) {
        return { ok: false, error: 'invalid_history' };
      }
      signatures.push(item.sig);
    }
    // 表情は署名の対象にしない（改ざんされても、一覧の中から選び直せるだけで害がないため）
    const emotion = expectedRole === 'assistant' && isEmotion(item.emotion) ? item.emotion : undefined;
    history.push({ role: expectedRole, content, ...(emotion && { emotion }) });
  }
  if (history.length % 2 !== 0) return { ok: false, error: 'invalid_history' };

  return { ok: true, requestId, message, ...(character && { character }), history, signatures };
};

/**
 * LLM に渡す messages を組み立てる。履歴が上限を超えたら、古い往復（user + assistant の組）から捨てる。
 * 組で捨てるので、messages は常に user で始まる。
 * 返答の表情のタグは画面に出す前に除いてあるので、ここで付け直す。タグのない返答が履歴に並ぶと、
 * モデルが次の返答にタグを付けなくなるため。
 */
export const buildMessages = (history: HistoryTurn[], message: string): ChatTurn[] => {
  let start = 0;
  const charsFrom = (from: number) => history.slice(from).reduce((sum, t) => sum + t.content.length, 0);
  while (
    start < history.length &&
    (history.length - start > chatLimits.maxHistoryMessages || charsFrom(start) > chatLimits.maxHistoryChars)
  ) {
    start += 2;
  }
  const kept = history
    .slice(start)
    .map(({ role, content, emotion }): ChatTurn => ({ role, content: emotion ? `[${emotion}] ${content}` : content }));
  return [...kept, { role: 'user', content: message }];
};
