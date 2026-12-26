import type { Emotion } from '../../src/config/expressions';

// 立ち絵の目パチと口パクのタイミング。DOM を使わない形にして、テストできるようにする

/**
 * 表情ごとの、目と口だけの部分画像（public/media/characters/anego/<表情>.<名前>.webp）。
 * 表情の画像は1枚ごとに髪や首元の絵が違い、全体を差し替えるとまばたきのたびにちらつくので、目と口だけを重ねる。
 * 口は、元の絵で閉じている表情には開いた口を、開いている表情には閉じた口を用意する
 */
export const FACE_PARTS: Record<Emotion, { eyes: string; mouth: string }> = {
  neutral: { eyes: 'eyes-closed', mouth: 'mouth-open' },
  happy: { eyes: 'eyes-closed', mouth: 'mouth-closed' },
  laugh: { eyes: 'eyes-closed', mouth: 'mouth-closed' },
  surprised: { eyes: 'eyes-closed', mouth: 'mouth-closed' },
  embarrassed: { eyes: 'eyes-closed', mouth: 'mouth-open' },
  worried: { eyes: 'eyes-closed', mouth: 'mouth-open' },
  gentle: { eyes: 'eyes-closed', mouth: 'mouth-open' },
  pout: { eyes: 'eyes-closed', mouth: 'mouth-open' },
};

export const faceMotionTiming = {
  blinkIntervalMinMs: 3000,
  blinkIntervalMaxMs: 6000,
  blinkClosedMs: 120,
  mouthStepMs: 140,
  speakMsPerChar: 60,
  /** 最後の文字を受け取ってから、口が動き続ける時間の上限 */
  speakMaxTailMs: 3000,
} as const;

export interface FaceMotionOptions {
  setEyesClosed: (closed: boolean) => void;
  /** true のとき、口を部分画像（元の絵と逆の開き方）にする */
  setMouthMoved: (moved: boolean) => void;
  random?: () => number;
}

export const createFaceMotion = ({ setEyesClosed, setMouthMoved, random = Math.random }: FaceMotionOptions) => {
  const t = faceMotionTiming;
  let active = false;
  let speakUntil = 0;
  let blinkTimer: ReturnType<typeof setTimeout> | undefined;
  let mouthTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleBlink = () => {
    const wait = t.blinkIntervalMinMs + random() * (t.blinkIntervalMaxMs - t.blinkIntervalMinMs);
    blinkTimer = setTimeout(() => {
      setEyesClosed(true);
      blinkTimer = setTimeout(() => {
        setEyesClosed(false);
        scheduleBlink();
      }, t.blinkClosedMs);
    }, wait);
  };

  const restMouth = () => {
    clearTimeout(mouthTimer);
    mouthTimer = undefined;
    setMouthMoved(false);
  };

  const stepMouth = (moved: boolean) => {
    if (performance.now() >= speakUntil) {
      restMouth();
      return;
    }
    setMouthMoved(moved);
    mouthTimer = setTimeout(() => stepMouth(!moved), t.mouthStepMs);
  };

  return {
    /** 止めると、目と口を元の絵に戻す。話している途中で再開したら、口パクも残りの時間だけ続ける */
    setActive(value: boolean) {
      if (value === active) return;
      active = value;
      if (active) {
        scheduleBlink();
        stepMouth(true);
        return;
      }
      clearTimeout(blinkTimer);
      setEyesClosed(false);
      restMouth();
    },
    /**
     * 受け取った文字数の分だけ、口パクの時間を延ばす。返答は短い時間にまとまって届くので、
     * 受信中だけ動かすと一瞬で終わってしまう
     */
    speak(chars: number) {
      const now = performance.now();
      speakUntil = Math.min(Math.max(now, speakUntil) + chars * t.speakMsPerChar, now + t.speakMaxTailMs);
      if (active && mouthTimer === undefined) stepMouth(true);
    },
    stopSpeaking() {
      speakUntil = 0;
      restMouth();
    },
  };
};
