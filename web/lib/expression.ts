import { DEFAULT_EMOTION, EMOTIONS, type Emotion } from '../../src/config/expressions';

// 立ち絵の表情の切り替え。画像を2枚重ね、次の表情を上の層でフェードインする。
// フェードの間は下の層を表示したままにするので、切り替えの途中でキャラが薄くならない

const src = (emotion: Emotion) => `/media/expressions/${emotion}.webp`;

export const createExpressionView = (first: HTMLImageElement, second: HTMLImageElement) => {
  let front = first;
  let back = second;
  let current: Emotion = DEFAULT_EMOTION;
  let sequence = 0;

  // 最初の切り替えで画像の読み込みを待たないように、先読みする
  for (const emotion of EMOTIONS) new Image().src = src(emotion);

  return {
    async show(emotion: Emotion) {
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
        if (mine === sequence) current = DEFAULT_EMOTION;
        return;
      }
      // 待っている間に別の表情に変わっていたら、そちらに任せる
      if (mine !== sequence) return;
      front.className = 'stage-image is-back';
      // 透明な状態を一度反映させてから表示しないと、トランジションが始まらない
      void incoming.offsetWidth;
      incoming.className = 'stage-image is-front';
      back = front;
      front = incoming;
    },
  };
};
