// 決まったセリフの音声（docs/design/m21-voice.md）。AI で作った音声のファイルを、押したときだけ再生する。
// 画面だけが読むので、Workers の API は使わない

export const VOICE_BUTTON_LABEL = 'AI音声で聞く';
export const VOICE_STOP_LABEL = '止める';

/**
 * 画面に出す文 → 音声ファイル。文面そのものを鍵にするので、文を変えたら音声と食い違う前にボタンが消える。
 * 文を変えるときは、音声も作り直してここを直す（test/voice.test.ts で気づける）
 */
const voiceByText: ReadonlyMap<string, string> = new Map([
  ['うわ、それは引きずるって。でもさ、気にしてるのって、ちゃんとやりたかったからっしょ？そこはまじでえらいと思う。', 'demo-1-1'],
  ['体が「休ませろ〜」って言ってるやつじゃんｗ寝るのも立派な予定だって。でも、ちょっともったいない気もしてる感じ？', 'demo-1-2'],
  ['もちろん！順番とか気にしなくていいから、いちばんモヤっとしたとこから話してみ？', 'demo-2-1'],
  ['ウチ的には、今日は小さいこと1個だけでよくない？5分で終わるやつ。できたら、それで今日は勝ちってことで！', 'demo-2-2'],
  ['はじめまして、Natsunaだよ！ウチはAIだから、気つかわなくてだいじょぶ。グチでも雑談でも、好きなとこから話して〜', 'greeting-first'],
  ['おかえり！前の続きでも、ぜんぜん別の話でもいいよ〜', 'greeting-returning'],
]);

/** 音声がない文では undefined（Mio と Kaori は、声が決まるまでない） */
export const voiceSrc = (text: string): string | undefined => {
  const name = voiceByText.get(text);
  return name && `/media/voice/anego/${name}.mp3`;
};
