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
  /** 容姿ではなく人柄を書く */
  description: string;
  mediaPath: string;
  /** 画像を用意してある表情。ほかは neutral の画像で表示する */
  emotions: readonly Emotion[];
  /** 目パチと口パクの部分画像があるか */
  hasFaceParts: boolean;
}

export const characters: Record<CharacterId, Character> = {
  anego: {
    name: 'Natsuna',
    description: '明るくて面倒見のいい姉御肌で、悩みも雑談も一緒に考えてくれるギャル。',
    mediaPath: '/media/expressions',
    emotions: EMOTIONS,
    hasFaceParts: true,
  },
  downer: {
    name: 'Mio',
    description: 'テンションは低めだけど面倒見がよく、急かさず静かに話を聞いてくれるギャル。',
    mediaPath: '/media/characters/downer',
    emotions: ['neutral'],
    hasFaceParts: false,
  },
  honne: {
    name: 'Kaori',
    description: '思ったことをはっきり言う毒舌だけど、本音で背中を押してくれるギャル。',
    mediaPath: '/media/characters/honne',
    emotions: ['neutral'],
    hasFaceParts: false,
  },
};

/** 会話画面の立ち絵の代替テキスト。AI と分かるようにする */
export const stageAlt = ({ name, description }: Character): string => `AI コンパニオン「${name}」のイラスト。${description}`;
