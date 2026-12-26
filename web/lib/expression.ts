import { type Character, DEFAULT_CHARACTER, characters } from '../../src/config/characters';
import { DEFAULT_EMOTION, type Emotion } from '../../src/config/expressions';
import { FACE_PARTS, createFaceMotion } from './face-motion';

// 立ち絵の表情の切り替え。画像を2枚重ね、次の表情を上の層でフェードインする。
// フェードの間は下の層を表示したままにするので、切り替えの途中でキャラが薄くならない。
// 目パチと口パクは、その上に目と口だけの部分画像を重ねる（タイミングは face-motion.ts）

/** public/css/app.css の .stage-image のトランジションの長さと合わせる */
export const FADE_MS = 300;

/** HTMLImageElement のうち使う部分だけ（テストで差し替えられるように） */
export interface StageImage {
  className: string;
  src: string;
  readonly offsetWidth: number;
  decode(): Promise<void>;
}

export interface ExpressionViewOptions {
  first: StageImage;
  second: StageImage;
  eyes: StageImage;
  mouth: StageImage;
  preload: (src: string) => void;
  /** 省略したら既定のキャラ */
  character?: Pick<Character, 'mediaPath' | 'emotions' | 'hasFaceParts'>;
}

export const createExpressionView = ({
  first,
  second,
  eyes,
  mouth,
  preload,
  character = characters[DEFAULT_CHARACTER],
}: ExpressionViewOptions) => {
  const { mediaPath, emotions, hasFaceParts } = character;
  const src = (name: string) => `${mediaPath}/${name}.webp`;
  let front = first;
  let back = second;
  /** 最後に頼まれた表情。読み込みを待つ間は、画面に出ている表情（shown）と違う */
  let current: Emotion = DEFAULT_EMOTION;
  let shown: Emotion = DEFAULT_EMOTION;
  let sequence = 0;
  let motionEnabled = false;
  // 表情のフェード中と、部分画像を読み込めなかった表情では false
  let partsReady = false;
  let partsSequence = 0;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;

  const partSetter = (image: StageImage) => (visible: boolean) => {
    image.className = visible ? 'stage-image stage-part' : 'stage-image stage-part is-hidden';
  };
  const motion = createFaceMotion({ setEyesClosed: partSetter(eyes), setMouthMoved: partSetter(mouth) });
  const updateMotion = () => motion.setActive(motionEnabled && partsReady);

  const loadParts = async (emotion: Emotion) => {
    if (!hasFaceParts) return;
    const parts = FACE_PARTS[emotion];
    const mine = ++partsSequence;
    eyes.src = src(`${emotion}.${parts.eyes}`);
    mouth.src = src(`${emotion}.${parts.mouth}`);
    try {
      await Promise.all([eyes.decode(), mouth.decode()]);
    } catch {
      // 部分画像がなくても会話には困らないので、この表情では動かさないだけにする
      return;
    }
    if (mine !== partsSequence) return;
    partsReady = true;
    updateMotion();
  };

  /** 別の表情の目や口が重ならないように、フェードが終わるまで部分画像を隠す */
  const switchParts = (emotion: Emotion) => {
    partsSequence++;
    partsReady = false;
    updateMotion();
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => void loadParts(emotion), FADE_MS);
  };

  // 最初の切り替えで画像の読み込みを待たないように、先読みする
  for (const emotion of emotions) {
    preload(src(emotion));
    if (!hasFaceParts) continue;
    const parts = FACE_PARTS[emotion];
    for (const part of [parts.eyes, parts.mouth]) preload(src(`${emotion}.${part}`));
  }
  void loadParts(current);

  return {
    async show(requested: Emotion) {
      // 画像を用意していない表情は、読みに行かない
      const emotion = emotions.includes(requested) ? requested : DEFAULT_EMOTION;
      if (emotion === current) return;
      current = emotion;
      const mine = ++sequence;
      const incoming = back;
      incoming.className = 'stage-image is-hidden';
      incoming.src = src(emotion);
      try {
        await incoming.decode();
      } catch {
        // 読み込めなければ、今の表情のままにする（次に同じ表情が来たら読み直す）
        if (mine === sequence) current = shown;
        return;
      }
      // 待っている間に別の表情に変わっていたら、そちらに任せる
      if (mine !== sequence) return;
      shown = emotion;
      switchParts(emotion);
      front.className = 'stage-image is-back';
      // 透明な状態を一度反映させてから表示しないと、トランジションが始まらない
      void incoming.offsetWidth;
      incoming.className = 'stage-image is-front';
      back = front;
      front = incoming;
    },
    speak: motion.speak,
    stopSpeaking: motion.stopSpeaking,
    /** 「動きを減らす」設定のときや、タブが裏にあるときに止める */
    setMotionEnabled(value: boolean) {
      motionEnabled = value;
      updateMotion();
    },
  };
};
