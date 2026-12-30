// 利用者が選べるキャラ。サーバと画面の両方から読むので、Workers の API は使わない。
// プロンプトはここに入れない（画面の JS に文面が混ざるため、src/chat/prompt.ts だけが読む）
import { EMOTIONS, type Emotion } from './expressions';

export const CHARACTER_IDS = ['anego', 'downer', 'honne'] as const;

export type CharacterId = (typeof CHARACTER_IDS)[number];

export const DEFAULT_CHARACTER: CharacterId = 'anego';

// オブジェクトのキーで照合すると __proto__ などが通るので、一覧との一致だけを見る
export const isCharacterId = (v: unknown): v is CharacterId => (CHARACTER_IDS as readonly unknown[]).includes(v);

export interface Character {
  /** 実在の人物と紛れないように、英語表記にする */
  name: string;
  /** 相談での役割。3人の違いがひと目で分かるようにする */
  role: string;
  /** 容姿ではなく人柄を書く */
  description: string;
  mediaPath: string;
  /** 画像を用意してある表情。ほかは neutral の画像で表示する */
  emotions: readonly Emotion[];
  /** 元の絵で口を開けている表情。口パクでは閉じた口を重ね、ほかの表情では開いた口を重ねる */
  openMouth: readonly Emotion[];
}

export const characters: Record<CharacterId, Character> = {
  anego: {
    name: 'Natsuna',
    role: '一緒に考える',
    description: '明るくて面倒見のいい姉御肌のギャル。',
    mediaPath: '/media/characters/anego',
    emotions: EMOTIONS,
    openMouth: ['happy', 'laugh', 'surprised'],
  },
  downer: {
    name: 'Mio',
    role: 'ただ聞く',
    description: 'テンション低めで、急かさず静かに聞いてくれるギャル。',
    mediaPath: '/media/characters/downer',
    emotions: EMOTIONS,
    openMouth: ['happy', 'surprised'],
  },
  honne: {
    name: 'Kaori',
    role: '背中を押す',
    description: '毒舌だけど、本音で言ってくれるギャル。',
    mediaPath: '/media/characters/honne',
    emotions: EMOTIONS,
    openMouth: ['happy', 'laugh', 'pout'],
  },
};

/** 会話画面の立ち絵の代替テキスト。AI と分かるようにする */
export const stageAlt = ({ name, description }: Character): string => `AI コンパニオン「${name}」のイラスト。${description}`;
