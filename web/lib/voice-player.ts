import { VOICE_BUTTON_LABEL, VOICE_STOP_LABEL, voiceSrc } from '../../src/config/voice';

// 用意した音声の再生。<audio> は使わない。静的配信が Range 要求に 206 で答えない場合、
// iPhone の Safari で再生できないことがあるので、ファイル全体を fetch してから Web Audio で鳴らす

let context: AudioContext | undefined;
let stopCurrent: (() => void) | undefined;

/** 再生中、または読み込み中の音声を止める */
export const stopVoice = () => stopCurrent?.();

export interface VoiceHooks {
  onStart?: (durationMs: number) => void;
  onStop?: () => void;
}

/** 音声のある文なら再生ボタンを返す。押したときに初めて読み込む */
export const createVoiceButton = (text: string, hooks: VoiceHooks = {}): HTMLButtonElement | null => {
  const src = voiceSrc(text);
  if (!src) return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary voice-button';
  button.textContent = VOICE_BUTTON_LABEL;

  const play = async () => {
    stopVoice();
    let source: AudioBufferSourceNode | undefined;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (stopCurrent === stop) stopCurrent = undefined;
      button.textContent = VOICE_BUTTON_LABEL;
      if (!source) return;
      source.onended = null;
      source.stop();
      hooks.onStop?.();
    };
    stopCurrent = stop;
    button.textContent = VOICE_STOP_LABEL;
    try {
      // iOS では、押した直後（最初の await より前）に resume を呼ばないと音が出ない
      context ??= new AudioContext();
      const resumed = context.resume();
      const res = await fetch(src);
      if (!res.ok) throw new Error(`voice ${res.status}`);
      const buffer = await context.decodeAudioData(await res.arrayBuffer());
      await resumed;
      if (stopped) return;
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = stop;
      source.start();
      hooks.onStart?.(buffer.duration * 1000);
    } catch {
      // 文字は読めるので、エラーの案内は出さずにボタンを戻す
      stop();
    }
  };

  button.addEventListener('click', () => {
    if (button.textContent === VOICE_STOP_LABEL) stopVoice();
    else void play();
  });
  return button;
};
