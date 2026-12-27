import { type Attribution, NO_ATTRIBUTION, parseAttribution } from '../../src/config/attribution';

// 広告や投稿の URL に付けた目印を、登録のときまでタブの中に持っておく。
// 端末に残し続けないよう、localStorage ではなく sessionStorage を使う。
// 保存が禁止されたブラウザでは参照するだけで例外になるので、取り出しも try の中で行う

const STORAGE_KEY = 'attribution';

type AttributionStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** 目印のない URL では、前に開いたページの目印を残す */
export const captureAttribution = (search: string, getStorage: () => AttributionStorage = () => sessionStorage) => {
  const params = new URLSearchParams(search);
  const found = parseAttribution({ source: params.get('utm_source'), campaign: params.get('utm_campaign') });
  if (!found.source) return;
  try {
    getStorage().setItem(STORAGE_KEY, JSON.stringify(found));
  } catch {
    // 記録できなくても、登録には影響しない
  }
};

export const readAttribution = (getStorage: () => AttributionStorage = () => sessionStorage): Attribution => {
  try {
    return parseAttribution(JSON.parse(getStorage().getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return NO_ATTRIBUTION;
  }
};
