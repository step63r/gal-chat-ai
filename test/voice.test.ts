import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { demoScripts } from '../src/config/demo';
import { greetings } from '../src/config/greetings';
import { VOICE_BUTTON_LABEL, VOICE_STOP_LABEL, voiceSrc } from '../src/config/voice';

const files = Object.keys(import.meta.glob('../public/media/voice/anego/*.mp3'));
const lines = [...demoScripts.anego.flat().map((c) => c.reply), greetings.anego.first, greetings.anego.returning];

describe('決まったセリフの音声', () => {
  it('Natsuna の見本の会話とあいさつは、今の文面のまま、すべて音声がある', () => {
    const paths = lines.map((text) => voiceSrc(text));
    expect(paths).not.toContain(undefined);
    expect(paths.map((p) => `../public${p}`).sort()).toEqual([...files].sort());
  });

  it('音声を用意していない文には、ファイルを返さない', () => {
    expect(voiceSrc(greetings.downer.first)).toBeUndefined();
    expect(voiceSrc('その場の返事')).toBeUndefined();
  });
});

const load = Object.values(import.meta.glob('../web/lib/voice-player.ts'))[0]!;

const setup = async (fetchImpl: () => Promise<Response>) => {
  const sources: { onended: (() => void) | null; start: () => void; stop: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal('AudioContext', class {
    resume = async () => {};
    decodeAudioData = async () => ({ duration: 2 });
    createBufferSource = () => {
      const s = { onended: null, start: () => {}, stop: vi.fn(), connect: () => {} };
      sources.push(s);
      return s;
    };
  });
  const fetchMock = vi.fn(fetchImpl);
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', {
    createElement: () => {
      let listener = () => {};
      return { textContent: '', addEventListener: (_: string, f: () => void) => (listener = f), click: () => listener() };
    },
  });
  vi.resetModules();
  const player = (await load()) as {
    createVoiceButton: (t: string, h?: object) => { textContent: string; click: () => void } | null;
  };
  return { ...player, sources, fetchMock };
};
const flush = () => new Promise((r) => setTimeout(r, 5));

describe('再生ボタン', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('押すまで読み込まない。押すと再生し、終わるとボタンが戻る', async () => {
    const { createVoiceButton, sources, fetchMock } = await setup(async () => new Response('x'));
    const onStart = vi.fn();
    const onStop = vi.fn();
    const button = createVoiceButton(lines[0]!, { onStart, onStop })!;
    expect(fetchMock).not.toHaveBeenCalled();
    button.click();
    await flush();
    expect(onStart).toHaveBeenCalledWith(2000);
    expect(button.textContent).toBe(VOICE_STOP_LABEL);
    sources[0]!.onended!();
    expect(button.textContent).toBe(VOICE_BUTTON_LABEL);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('別の音声を押すと、前の音声を止める', async () => {
    const { createVoiceButton, sources } = await setup(async () => new Response('x'));
    const [a, b] = [createVoiceButton(lines[0]!)!, createVoiceButton(lines[1]!)!];
    a.click();
    await flush();
    b.click();
    await flush();
    expect(sources[0]!.stop).toHaveBeenCalledTimes(1);
    expect([a.textContent, b.textContent]).toEqual([VOICE_BUTTON_LABEL, VOICE_STOP_LABEL]);
  });

  it('読み込み中に止めたら鳴らさない。読み込みに失敗したらボタンを戻す', async () => {
    const ok = await setup(async () => new Response('x'));
    const a = ok.createVoiceButton(lines[0]!)!;
    a.click();
    a.click();
    await flush();
    expect(ok.sources).toHaveLength(0);
    const ng = await setup(async () => new Response('x', { status: 404 }));
    const b = ng.createVoiceButton(lines[0]!)!;
    b.click();
    await flush();
    expect(b.textContent).toBe(VOICE_BUTTON_LABEL);
  });
});
