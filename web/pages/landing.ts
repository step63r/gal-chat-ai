import { CHARACTER_IDS, type CharacterId, DEFAULT_CHARACTER, characters } from '../../src/config/characters';
import {
  DEMO_REPLY_DELAY_MS,
  type DemoChoice,
  demoInitialEmotion,
  demoScripts,
  demoSignupLabel,
} from '../../src/config/demo';
import type { Emotion } from '../../src/config/expressions';
import { saveCharacter } from '../lib/character-choice';
import { byId } from '../lib/dom';
import { sendFunnel } from '../lib/funnel';
import { createVoiceButton, stopVoice } from '../lib/voice-player';

// 登録の前の「見本の会話」。用意した文章を出すだけで、会話の API は呼ばない。
// JS が動かないときは、HTML に書いた会話の例がそのまま残る

const face = byId('demo-face');
const faceImage = byId<HTMLImageElement>('demo-face-image');
const log = byId('demo-log');
const choices = byId('demo-choices');
const end = byId('demo-end');
const signup = byId<HTMLAnchorElement>('demo-signup');
const picks = CHARACTER_IDS.map((id) => [id, byId<HTMLButtonElement>(`demo-pick-${id}`)] as const);

let selected: CharacterId = DEFAULT_CHARACTER;
let timer: ReturnType<typeof setTimeout> | undefined;
const preloaded = new Set<string>();

const imageSrc = (id: CharacterId, emotion: Emotion) => `${characters[id].mediaPath}/${emotion}.webp`;

/** 画像は大きいので、触られた相手の、使う表情だけを先に読む */
const preload = (id: CharacterId) => {
  for (const { emotion } of demoScripts[id].flat()) {
    const src = imageSrc(id, emotion);
    if (preloaded.has(src)) continue;
    preloaded.add(src);
    new Image().src = src;
  }
};

const bubble = (speaker: string, className: string, text: string) => {
  const p = document.createElement('p');
  p.className = `msg ${className}`;
  const who = document.createElement('span');
  who.className = 'visually-hidden';
  who.textContent = `${speaker}：`;
  const body = document.createElement('span');
  body.textContent = text;
  p.append(who, body);
  return p;
};

const showChoices = (turn: 0 | 1) => {
  choices.replaceChildren(
    ...demoScripts[selected][turn].map((choice) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = choice.user;
      button.addEventListener('click', () => say(turn, choice));
      return button;
    }),
  );
};

const say = (turn: 0 | 1, choice: DemoChoice) => {
  stopVoice();
  const id = selected;
  sendFunnel('demo_start');
  preload(id);
  choices.replaceChildren();
  log.append(bubble('あなた', 'msg-user', choice.user));
  const reply = () => {
    faceImage.src = imageSrc(id, choice.emotion);
    const item = bubble(`${characters[id].name}（見本）`, 'msg-assistant', choice.reply);
    const voice = createVoiceButton(choice.reply, { onStart: () => sendFunnel('demo_voice') });
    if (voice) item.append(voice);
    log.append(item);
    if (turn === 0) {
      showChoices(1);
      return;
    }
    end.hidden = false;
    sendFunnel('demo_finish');
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  timer = setTimeout(reply, reduced ? 0 : DEMO_REPLY_DELAY_MS);
};

/** 相手を決めて、最初からやり直す */
const select = (id: CharacterId) => {
  clearTimeout(timer);
  stopVoice();
  selected = id;
  for (const [pickId, button] of picks) button.setAttribute('aria-pressed', String(pickId === id));
  face.className = `lp-face lp-face-${id}`;
  faceImage.src = imageSrc(id, demoInitialEmotion[id]);
  log.replaceChildren();
  end.hidden = true;
  signup.textContent = demoSignupLabel(characters[id].name);
  showChoices(0);
};

for (const [id, button] of picks) {
  button.addEventListener('click', () => {
    if (id === selected) return;
    preload(id);
    select(id);
  });
}
// 同じブラウザで登録したら、ここで選んだ相手の会話画面が開く
signup.addEventListener('click', () => saveCharacter(selected));

select(DEFAULT_CHARACTER);
byId('demo-static').hidden = true;
byId('demo').hidden = false;
sendFunnel('lp_view');
