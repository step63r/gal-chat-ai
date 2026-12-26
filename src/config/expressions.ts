// キャラの表情。返答の先頭のタグ（[happy] など）、画面の画像（public/media/characters/anego/<名前>.webp）、
// システムプロンプトの一覧は、この名前でそろえる（test/emotion.test.ts で照合している）。
// サーバと画面の両方から読むので、Workers の API は使わない
export const EMOTIONS = ['neutral', 'happy', 'laugh', 'surprised', 'embarrassed', 'worried', 'gentle', 'pout'] as const;

export type Emotion = (typeof EMOTIONS)[number];

export const DEFAULT_EMOTION: Emotion = 'neutral';

export const isEmotion = (v: unknown): v is Emotion => (EMOTIONS as readonly unknown[]).includes(v);
