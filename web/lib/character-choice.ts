import { type CharacterId, isCharacterId } from '../../src/config/characters';

// 話す相手の決め方。URL の指定を優先するのは、タブごとの相手が再読み込みで変わらないようにするため。
// 保存が禁止されたブラウザでは localStorage を参照するだけで例外になるので、取り出しも try の中で行う

const STORAGE_KEY = 'chat:character';

type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const readSaved = (getStorage: () => ChoiceStorage): CharacterId | null => {
  try {
    const v = getStorage().getItem(STORAGE_KEY);
    return isCharacterId(v) ? v : null;
  } catch {
    return null;
  }
};

/** 決められなければ null（選ぶ画面を出す） */
export const resolveCharacter = (search: string, getStorage: () => ChoiceStorage = () => localStorage): CharacterId | null => {
  const fromUrl = new URLSearchParams(search).get('character');
  return isCharacterId(fromUrl) ? fromUrl : readSaved(getStorage);
};

export const saveCharacter = (id: CharacterId, getStorage: () => ChoiceStorage = () => localStorage) => {
  try {
    getStorage().setItem(STORAGE_KEY, id);
  } catch {
    // 覚えられなくても、URL の指定で会話できる
  }
};
