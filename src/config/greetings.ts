// 会話画面の最初のひとことと、話題の例（docs/design/m18-greeting-keep-prompt.md）。
// 画面に出すだけの固定文で、LLM には送らず、会話の履歴にも入れない（署名のない assistant 発言は、次の送信で拒否されるため）。
// 離れていたことを責める文面にしない（CLAUDE.md 6章）
import type { CharacterId } from './characters';

export interface Greeting {
  /** 履歴がないとき */
  first: string;
  /** 前の会話が残っている状態で、画面を開いたとき */
  returning: string;
  /** 履歴がないときだけ出す */
  topics: readonly [string, string, string];
}

export const greetings: Record<CharacterId, Greeting> = {
  anego: {
    first: 'はじめまして、Natsunaだよ！ウチはAIだから、気つかわなくてだいじょぶ。グチでも雑談でも、好きなとこから話して〜',
    returning: 'おかえり！前の続きでも、ぜんぜん別の話でもいいよ〜',
    topics: ['今日あったこと、聞いて', '休みの日の予定、一緒に考えて', '最近ちょっとモヤモヤしてる'],
  },
  downer: {
    first: 'ん、Mio。AIだよ。話はちゃんと聞くから、ゆっくりでいいよ。',
    returning: 'ん、おかえり。続きでも、別の話でも。',
    topics: ['今日はなんか疲れた', 'ただ聞いてほしい話がある', 'なんとなく眠れない'],
  },
  honne: {
    first: 'Kaori、AIね。迷ってること、ひとつ出してみな。どっちがいいか、あーしが言い切るから。',
    returning: 'おかえり。で、今日はなに話す？',
    topics: ['2つで迷ってることがある', '断りづらい誘いがある', 'ずっと先延ばしにしてることがある'],
  },
};
