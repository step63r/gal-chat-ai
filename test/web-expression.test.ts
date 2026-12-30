import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHARACTER_IDS, characters } from '../src/config/characters';
import { EMOTIONS } from '../src/config/expressions';
import { FADE_MS, type StageImage, createExpressionView } from '../web/lib/expression';
import { createFaceMotion, faceMotionTiming, faceParts } from '../web/lib/face-motion';

const t = faceMotionTiming;
// 使うのは名前だけ
const images = Object.keys(import.meta.glob('../public/media/characters/*/*.webp', { query: '?raw', import: 'default', eager: true }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('目パチと口パクのタイミング', () => {
  const setup = (random = 0) => {
    const state = { eyesClosed: false, mouthMoved: false, mouthChanges: 0 };
    const motion = createFaceMotion({
      setEyesClosed: (v) => {
        state.eyesClosed = v;
      },
      setMouthMoved: (v) => {
        if (v !== state.mouthMoved) state.mouthChanges++;
        state.mouthMoved = v;
      },
      random: () => random,
    });
    return { state, motion };
  };

  it.each([
    ['最短', 0, 3000],
    ['中間', 0.5, 4500],
    ['最長', 1, 6000],
  ])('目を%sの間隔で閉じ、120ms で開くことを繰り返す', (_name, random, wait) => {
    const { state, motion } = setup(random);
    motion.setActive(true);
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(wait - 1);
      expect(state.eyesClosed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(state.eyesClosed).toBe(true);
      vi.advanceTimersByTime(119);
      expect(state.eyesClosed).toBe(true);
      vi.advanceTimersByTime(1);
      expect(state.eyesClosed).toBe(false);
    }
  });

  it('目を閉じている途中で止めたら、すぐに開いて、その後も動かない', () => {
    const { state, motion } = setup();
    motion.setActive(true);
    vi.advanceTimersByTime(t.blinkIntervalMinMs);
    expect(state.eyesClosed).toBe(true);
    motion.setActive(false);
    expect(state.eyesClosed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('受け取った文字数の分だけ口を動かし、最後は元の口に戻す', () => {
    const { state, motion } = setup();
    motion.setActive(true);
    expect(state.mouthMoved).toBe(false);
    motion.speak(10);
    expect(state.mouthMoved).toBe(true);
    vi.advanceTimersByTime(t.mouthStepMs);
    expect(state.mouthMoved).toBe(false);
    vi.advanceTimersByTime(600);
    expect(state.mouthMoved).toBe(false);
    const changes = state.mouthChanges;
    expect(changes).toBeGreaterThanOrEqual(4);
    vi.advanceTimersByTime(2000);
    expect(state.mouthChanges).toBe(changes);
  });

  it('続けて届いた文字の分は足し合わせる', () => {
    const { state, motion } = setup();
    motion.setActive(true);
    motion.speak(10);
    motion.speak(10);
    vi.advanceTimersByTime(900);
    const changes = state.mouthChanges;
    vi.advanceTimersByTime(t.mouthStepMs);
    expect(state.mouthChanges).toBeGreaterThan(changes);
  });

  it('長い返答がまとめて届いても、受信のあと3秒ほどで止まる', () => {
    const { state, motion } = setup(1);
    motion.setActive(true);
    motion.speak(600);
    vi.advanceTimersByTime(3000 + t.mouthStepMs);
    const changes = state.mouthChanges;
    expect(state.mouthMoved).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(state.mouthChanges).toBe(changes);
  });

  it('stopSpeaking で口をすぐに戻し、目パチは続ける', () => {
    const { state, motion } = setup();
    motion.setActive(true);
    motion.speak(50);
    motion.stopSpeaking();
    expect(state.mouthMoved).toBe(false);
    vi.advanceTimersByTime(t.blinkIntervalMinMs);
    expect(state.mouthMoved).toBe(false);
    expect(state.eyesClosed).toBe(true);
  });

  it('止めている間に届いた文字は、再開したときに残りの時間だけ口を動かす', () => {
    const { state, motion } = setup();
    motion.speak(10);
    expect(state.mouthMoved).toBe(false);
    vi.advanceTimersByTime(300);
    motion.setActive(true);
    expect(state.mouthMoved).toBe(true);
    motion.setActive(false);
    vi.advanceTimersByTime(300);
    motion.setActive(true);
    expect(state.mouthMoved).toBe(false);
  });
});

describe('部分画像', () => {
  it.each(CHARACTER_IDS.flatMap((id) => EMOTIONS.map((emotion) => [id, emotion] as const)))(
    '%s の %s の目と口の画像がある',
    (id, emotion) => {
      const parts = faceParts(emotion, characters[id].openMouth);
      for (const part of [parts.eyes, parts.mouth]) {
        expect(images).toContain(`../public/media/characters/${id}/${emotion}.${part}.webp`);
      }
    },
  );
});

describe('表情の切り替え', () => {
  const setup = async (failing: Set<string> = new Set()) => {
    const image = (className: string) => {
      const img = {
        className,
        src: '',
        offsetWidth: 0,
        decode: async () => {
          if ([...failing].some((f) => img.src.endsWith(`/${f}.webp`))) throw new Error('decode failed');
        },
      };
      return img satisfies StageImage;
    };
    const first = image('stage-image is-front');
    first.src = '/media/characters/anego/neutral.webp';
    const second = image('stage-image is-hidden');
    const eyes = image('stage-image stage-part is-hidden');
    const mouth = image('stage-image stage-part is-hidden');
    const preloaded: string[] = [];
    const view = createExpressionView({ first, second, eyes, mouth, preload: (s) => preloaded.push(s) });
    view.setMotionEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    const shown = () => [first, second].find((i) => i.className.includes('is-front'))?.src;
    const visible = (i: StageImage) => !i.className.includes('is-hidden');
    return { view, eyes, mouth, preloaded, shown, visible };
  };

  it('読み込みに失敗したあとでも、neutral に切り替えられる', async () => {
    const { view, shown } = await setup(new Set(['laugh']));
    await view.show('happy');
    await view.show('laugh');
    expect(shown()).toBe('/media/characters/anego/happy.webp');
    await view.show('neutral');
    expect(shown()).toBe('/media/characters/anego/neutral.webp');
  });

  it('読み込みに失敗した表情は、次に読み直す', async () => {
    const failing = new Set(['laugh']);
    const { view, shown } = await setup(failing);
    await view.show('laugh');
    failing.clear();
    await view.show('laugh');
    expect(shown()).toBe('/media/characters/anego/laugh.webp');
  });

  it('フェードの間は目と口を隠し、終わったら新しい表情の画像で再開する', async () => {
    const { view, eyes, mouth, visible } = await setup();
    view.speak(50);
    expect(visible(mouth)).toBe(true);
    expect(mouth.src).toBe('/media/characters/anego/neutral.mouth-open.webp');
    await view.show('happy');
    expect(visible(mouth)).toBe(false);
    await vi.advanceTimersByTimeAsync(FADE_MS - 1);
    expect(visible(mouth)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible(mouth)).toBe(true);
    expect(mouth.src).toBe('/media/characters/anego/happy.mouth-closed.webp');
    expect(eyes.src).toBe('/media/characters/anego/happy.eyes-closed.webp');
  });

  it('部分画像を読み込めないときは、動かさずに表情だけを出す', async () => {
    const { view, mouth, shown, visible } = await setup(new Set(['happy.eyes-closed']));
    await view.show('happy');
    await vi.advanceTimersByTimeAsync(FADE_MS);
    view.speak(50);
    expect(shown()).toBe('/media/characters/anego/happy.webp');
    expect(visible(mouth)).toBe(false);
  });

  it('動きを止めている間は、話しても口が動かない', async () => {
    const { view, mouth, visible } = await setup();
    view.setMotionEnabled(false);
    view.speak(50);
    expect(visible(mouth)).toBe(false);
  });

  it('使う画像をすべて先読みする', async () => {
    const { preloaded } = await setup();
    expect(preloaded.map((s) => `../public${s}`).sort()).toEqual(images.filter((i) => i.includes('/anego/')).sort());
  });
});
