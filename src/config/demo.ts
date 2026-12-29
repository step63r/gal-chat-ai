// 紹介ページの「見本の会話」の文面（docs/design/m19-demo.md）。AI は呼ばず、ここに用意した文章だけを出す。
// 画面だけが読むので、Workers の API は使わない
import type { CharacterId } from './characters';
import type { Emotion } from './expressions';

export interface DemoChoice {
  user: string;
  emotion: Emotion;
  reply: string;
}

/** 1往復ごとに2つの選択肢。2回目は、1回目にどちらを選んでも同じ */
export type DemoScript = readonly [readonly [DemoChoice, DemoChoice], readonly [DemoChoice, DemoChoice]];

export const demoScripts: Record<CharacterId, DemoScript> = {
  anego: [
    [
      {
        user: '仕事でミスして、まだ引きずってる',
        emotion: 'gentle',
        reply: 'うわ、それは引きずるって。でもさ、気にしてるのって、ちゃんとやりたかったからっしょ？そこはまじでえらいと思う。',
      },
      {
        user: '休みの日、いつも寝て終わる',
        emotion: 'laugh',
        reply: '体が「休ませろ〜」って言ってるやつじゃんｗ寝るのも立派な予定だって。でも、ちょっともったいない気もしてる感じ？',
      },
    ],
    [
      {
        user: 'もうちょっと聞いてほしい',
        emotion: 'happy',
        reply: 'もちろん！順番とか気にしなくていいから、いちばんモヤっとしたとこから話してみ？',
      },
      {
        user: 'どうしたらいいと思う？',
        emotion: 'happy',
        reply: 'ウチ的には、今日は小さいこと1個だけでよくない？5分で終わるやつ。できたら、それで今日は勝ちってことで！',
      },
    ],
  ],
  downer: [
    [
      { user: '今日はなんか、疲れた', emotion: 'gentle', reply: 'ん…おつかれ。ちゃんと一日、終わらせてきたんだね。' },
      {
        user: '眠れなくて、スマホ見てる',
        emotion: 'neutral',
        reply: 'あー…目だけ冴えてるやつね。無理に寝ようとしなくていいよ。',
      },
    ],
    [
      { user: 'ちょっと聞いてくれる？', emotion: 'gentle', reply: 'ん、聞くよ。まとまってなくていいから、出てきた順でいい。' },
      { user: 'とくに理由はないんだけど', emotion: 'gentle', reply: 'うん。理由ないときも、あるよね。…そのままでいいよ。' },
    ],
  ],
  honne: [
    [
      { user: '断りづらい誘いがある', emotion: 'neutral', reply: '断りな。行きたくない時点で、答えは出てるっしょ。' },
      { user: '返信、ずっと後回しにしてる', emotion: 'pout', reply: '出た、後回しｗ悩んでる時間のほうが、打つ時間より長いって。' },
    ],
    [
      { user: 'でも、なんか気まずい', emotion: 'laugh', reply: '気まずいのは最初の10秒だけ。一行送って終わり、はい決定。' },
      { user: '背中押して', emotion: 'happy', reply: 'よし、今スマホ持ってるっしょ？そのまま一行だけ打ちな。迷うのはそのあと。' },
    ],
  ],
};

/** 返事を出すまでの間（ミリ秒） */
export const DEMO_REPLY_DELAY_MS = 600;

/** 相手を選んだときの、会話を始める前の表情。冒頭の顔と同じにして、読み込み済みの画像を使う */
export const demoInitialEmotion: Record<CharacterId, Emotion> = {
  anego: 'happy',
  downer: 'gentle',
  honne: 'happy',
};

export const demoSignupLabel = (name: string): string => `${name}と無料で話してみる`;
