// 利用者が選べるキャラ。サーバと画面の両方から読むので、Workers の API は使わない。
// プロンプトはここに入れない（画面の JS に文面が混ざるため、src/chat/prompt.ts だけが読む）
import { EMOTIONS, type Emotion } from './expressions';

export const CHARACTER_IDS = ['anego', 'downer', 'honne'] as const;

export type CharacterId = (typeof CHARACTER_IDS)[number];

export const DEFAULT_CHARACTER: CharacterId = 'anego';

// オブジェクトのキーで照合すると __proto__ などが通るので、一覧との一致だけを見る
export const isCharacterId = (v: unknown): v is CharacterId => (CHARACTER_IDS as readonly unknown[]).includes(v);

export interface Character {
  /** 名前が決まるまでは、役割の名前で出す */
  name: string;
  role: string;
  alt: string;
  mediaPath: string;
  /** 画像を用意してある表情。ほかは neutral の画像で表示する */
  emotions: readonly Emotion[];
  /** 目パチと口パクの部分画像があるか */
  hasFaceParts: boolean;
}

export const characters: Record<CharacterId, Character> = {
  anego: {
    name: '姉御肌（仮）',
    role: '一緒に考える',
    alt: 'AI コンパニオンのキャラクターのイラスト（金髪でサイドテールの女性）',
    mediaPath: '/media/expressions',
    emotions: EMOTIONS,
    hasFaceParts: true,
  },
  // 画像が仮なので、alt には髪型などの見た目を書かない
  downer: {
    name: 'ダウナー系（仮）',
    role: 'ただ聞く',
    alt: 'AI コンパニオンのキャラクターのイラスト（ダウナー系）',
    mediaPath: '/media/characters/downer',
    emotions: ['neutral'],
    hasFaceParts: false,
  },
  honne: {
    name: '毒舌・本音系（仮）',
    role: '背中を押す',
    alt: 'AI コンパニオンのキャラクターのイラスト（毒舌・本音系）',
    mediaPath: '/media/characters/honne',
    emotions: ['neutral'],
    hasFaceParts: false,
  },
};
