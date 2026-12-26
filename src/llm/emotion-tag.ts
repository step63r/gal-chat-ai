/**
 * ストリーミング出力の先頭にある表情のタグ（[happy] など）を取り出して、本文から除く。
 *
 * - 除くのは「先頭の [英字だけ]」に限る。システムプロンプトのカナリア（[canary: ...]）のような形は
 *   本文として残し、後段の出力の検査（output-guard.ts）に必ず通す。
 * - 一覧にない名前は neutral にする（プロンプトインジェクションで想定外の値が出ても、画面に渡さない）。
 * - タグがなければ emotion は返さない（モデルがタグを付けたかどうかを区別できるようにするため）。
 * - [emergency] は、先頭か、先頭の表情のタグの直後にあるときだけ認める（本文の途中では差し替えない）。
 */
import { DEFAULT_EMOTION, EMOTIONS, type Emotion, isEmotion } from '../config/expressions';

export interface TagResult {
  /** タグが確定した回にだけ入る */
  emotion?: Emotion;
  /** [emergency] が確定した回にだけ入る。以降の本文は返さない */
  emergency?: true;
  text: string;
}

// 表情ではなく、返答を固定文に差し替える合図。画面の表情の一覧には入れない
const EMERGENCY_TAG = '[emergency]';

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
  // head: 先頭のタグを待つ。afterTag: 表情のタグの直後に [emergency] が続くかを見る
  let state: 'head' | 'afterTag' | 'body' | 'emergency' = 'head';

  const emergency = (): TagResult => {
    state = 'emergency';
    buffer = '';
    return { emergency: true, text: '' };
  };

  // タグの直後の空白や改行は、次のチャンクで届くこともあるので、本文が始まるまで buffer に残す
  const afterTag = (): TagResult => {
    const rest = buffer.trimStart();
    const lower = rest.toLowerCase();
    if (lower.startsWith(EMERGENCY_TAG)) return emergency();
    // 途中まで届いた [emergency] を本文として流すと、取り消せない
    if (EMERGENCY_TAG.startsWith(lower)) return { text: '' };
    state = 'body';
    buffer = '';
    return { text: rest };
  };

  return {
    push(chunk: string): TagResult {
      if (state === 'emergency') return { text: '' };
      if (state === 'body') return { text: chunk };
      buffer += chunk;
      if (state === 'afterTag') return afterTag();
      const head = buffer.trimStart();
      if (head === '' || PARTIAL_TAG.test(head)) return { text: '' };
      const match = COMPLETE_TAG.exec(head);
      if (!match) {
        state = 'body';
        const text = buffer;
        buffer = '';
        return { text };
      }
      const name = (match[1] as string).toLowerCase();
      if (`[${name}]` === EMERGENCY_TAG) return emergency();
      state = 'afterTag';
      buffer = head.slice(match[0].length);
      return { emotion: isEmotion(name) ? name : DEFAULT_EMOTION, ...afterTag() };
    },
    /** ストリーム終了時に、タグかどうか決まらなかった分を本文として返す */
    flush(): string {
      const rest = state === 'head' ? buffer : state === 'afterTag' ? buffer.trimStart() : '';
      buffer = '';
      if (state !== 'emergency') state = 'body';
      return rest;
    },
  };
};
