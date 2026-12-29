import { CHARACTER_IDS, characters } from '../../src/config/characters';
import { DEFAULT_EMOTION } from '../../src/config/expressions';
import { resolveCharacter } from '../lib/character-choice';
import { byId } from '../lib/dom';

// 話す相手を選ぶ画面。カードはただのリンクにして、キーボードと読み上げでそのまま使えるようにする

const list = byId<HTMLUListElement>('characters');
// この画面の URL には指定がないので、前に選んだ相手になる
const last = resolveCharacter(location.search);

const span = (className: string, text: string): HTMLSpanElement => {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
};

for (const id of CHARACTER_IDS) {
  const { name, role, description, mediaPath } = characters[id];
  const image = document.createElement('img');
  image.src = `${mediaPath}/${DEFAULT_EMOTION}.webp`;
  // 名前と説明文が隣にあるので、リンクの読み上げを長くしない
  image.alt = '';
  image.width = 832;
  image.height = 1216;

  const text = span('character-text', '');
  text.append(span('character-name', name), span('character-role', role), span('muted', description));

  const card = document.createElement('a');
  card.className = 'character-card';
  card.href = `/chat?character=${id}`;
  card.append(image, text);
  if (id === last) {
    card.setAttribute('aria-current', 'true');
    text.append(span('character-last', '前回の相手'));
  }

  const li = document.createElement('li');
  li.append(card);
  list.append(li);
}
