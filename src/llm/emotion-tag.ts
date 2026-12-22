/**
 * ストリーミング出力の先頭にある表情のタグ（[happy] など）を取り出して、本文から除く。
 *
 * - 除くのは「先頭の [英字だけ]」に限る。システムプロンプトのカナリア（[canary: ...]）のような形は
 *   本文として残し、後段の出力の検査（output-guard.ts）に必ず通す。
 * - 一覧にない名前は neutral にする（プロンプトインジェクションで想定外の値が出ても、画面に渡さない）。
 * - タグがなければ emotion は返さない（モデルがタグを付けたかどうかを区別できるようにするため）。
 */
import { DEFAULT_EMOTION, EMOTIONS, type Emotion, isEmotion } from '../config/expressions';

export interface TagResult {
  /** タグが確定した回にだけ入る */
  emotion?: Emotion;
  text: string;
}

const COMPLETE_TAG = /^\[([A-Za-z]{1,20})\]/;
const PARTIAL_TAG = /^\[[A-Za-z]{0,20}$/;

// モデルが指示に反して末尾に付けることがある。本文の文末の [ ] を消さないよう、一覧にある名前だけを除く
const TRAILING_TAG = new RegExp(`\\s*\\[(${EMOTIONS.join('|')})\\]\\s*$`);

/**
 * ストリームの最後の部分から、末尾のタグを除く。出力の検査（output-guard.ts）が保留している末尾は
 * タグより長いので、終了時の残りだけを見れば足りる
 */
export const splitTrailingTag = (rest: string): TagResult => {
  const match = TRAILING_TAG.exec(rest);
  return match ? { emotion: match[1] as Emotion, text: rest.slice(0, match.index) } : { text: rest };
};

export const createEmotionTagParser = () => {
  let buffer = '';
  let decided = false;
  // タグの直後の空白や改行は、次のチャンクで届くこともある
  let trimNext = false;

  const body = (text: string): string => {
    if (!trimNext) return text;
    const trimmed = text.trimStart();
    if (trimmed) trimNext = false;
    return trimmed;
  };

  return {
    push(chunk: string): TagResult {
      if (decided) return { text: body(chunk) };
      buffer += chunk;
      const head = buffer.trimStart();
      if (head === '' || PARTIAL_TAG.test(head)) return { text: '' };
      decided = true;
      const match = COMPLETE_TAG.exec(head);
      if (!match) {
        const text = buffer;
        buffer = '';
        return { text };
      }
      buffer = '';
      trimNext = true;
      const name = (match[1] as string).toLowerCase();
      return { emotion: isEmotion(name) ? name : DEFAULT_EMOTION, text: body(head.slice(match[0].length)) };
    },
    /** ストリーム終了時に、タグかどうか決まらなかった分を本文として返す */
    flush(): string {
      const rest = decided ? '' : buffer;
      buffer = '';
      decided = true;
      return rest;
    },
  };
};
