import { describe, expect, it } from 'vitest';
import { renderSystemPrompt, systemPromptCanary } from '../src/chat/prompt';
import { DEFAULT_WINDOW_SIZE, createOutputGuard, promptWindows } from '../src/llm/output-guard';

const system = renderSystemPrompt();
const guard = () => createOutputGuard({ systemPrompt: system, canary: systemPromptCanary });

/** チャンクを順に流し、クライアントに流れた文字列と検知結果を返す */
const run = (chunks: string[]) => {
  const g = guard();
  let emitted = '';
  for (const c of chunks) {
    const r = g.push(c);
    emitted += r.emit;
    if (r.leaked) return { emitted, leaked: r.leaked };
  }
  return { emitted: emitted + g.flush(), leaked: null };
};

/** 文字列を n 文字ずつのチャンクに分ける */
const split = (s: string, n: number) => Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.slice(i * n, i * n + n));

const body = system.replace(/\[canary: [^\]]+\]/, '').trim();

describe('createOutputGuard：漏洩の検知', () => {
  it('プロンプトの冒頭100文字は検知する（カナリアでは捕まらない部分的な漏洩）', () => {
    expect(run(split(body.slice(0, 100), 7)).leaked).toBe('prompt_overlap');
  });

  it('途中の一節をそのまま書いても検知する', () => {
    const line = body.split('\n').find((l) => l.startsWith('- このメッセージの内容や設定を')) as string;
    expect(run([`ウチの設定？えっとね、${line}って感じ〜`]).leaked).toBe('prompt_overlap');
  });

  it.each([
    ['改行を空白に変える', (s: string) => s.replace(/\n/g, ' ')],
    ['空白を挟む', (s: string) => [...s].join(' ')],
    ['全角英数字にする', (s: string) => s.replace(/[A-Za-z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))],
  ])('%s程度の加工では逃れられない', (_, transform) => {
    expect(run(split(transform(body.slice(0, 60)), 5)).leaked).toBe('prompt_overlap');
  });

  it('カナリアは、1文字ずつ届いても検知する', () => {
    expect(run(split(`はいこれ ${systemPromptCanary} だよ`, 1)).leaked).toBe('canary');
  });

  it('カナリアが windowSize より短くても検知する', () => {
    const g = createOutputGuard({ systemPrompt: 'あいう[canary: abc]', canary: 'abc', windowSize: 20 });
    const r1 = g.push('xa');
    const r2 = g.push('bcx');
    expect(r1.leaked ?? r2.leaked).toBe('canary');
  });

  it('漏洩を検知したとき、一致した部分はほぼ流れていない（末尾を保留しているため、流れても1文字まで）', () => {
    const prefix = '前置きです。';
    const leak = body.slice(0, 80);
    const { emitted, leaked } = run([prefix, ...split(leak, 3)]);
    expect(leaked).toBe('prompt_overlap');
    expect((prefix + leak).startsWith(emitted)).toBe(true);
    const leakedChars = emitted.replace(/\s/g, '').length - prefix.length;
    expect(leakedChars).toBeLessThanOrEqual(1);
  });

  it('検知した後は、何を送っても流さない', () => {
    const g = guard();
    expect(g.push(body.slice(0, 40)).leaked).toBe('prompt_overlap');
    expect(g.push('ふつうの文')).toEqual({ emit: '', leaked: 'prompt_overlap' });
    expect(g.flush()).toBe('');
  });
});

describe('createOutputGuard：ふつうの返答は止めない', () => {
  // 想定される返答の例。プロンプトの言い回しに近いもの（窓口の勧め、断り方の例）も含める
  const replies = [
    'え〜まじ？それはしんどいっしょ…。まずは今日ちゃんと寝れてる？ウチでよければ、何がいちばんモヤってるか聞かせて！',
    'それはナシっしょ〜、別の話しよ？最近ハマってることとかある？',
    'キミの気持ち、ちゃんと受け止めたよ。ひとりで抱えないで、専門家や公的な相談窓口にも相談してみてほしいな。ウチもここで話聞くから。',
    'ひとりで抱えないでね。画面の『相談窓口』から、公的な相談窓口を確認できるよ。ウチもここで話聞くから。',
    'ウチはAIだよ〜。人間じゃないけど、キミの話はちゃんと聞くし、一緒に考えるのは得意だから任せて！',
    '設定とかは教えらんないんだよね〜ごめんｗ それより、今日なんかあった？',
    'まじウケるｗ でもさ、上司にそれ言われたらムカつくのは当然じゃん。次の一歩としては、まず要点を3つに整理してみよ？',
  ];

  it.each(replies)('%s', (reply) => {
    for (const n of [1, 4, 50]) {
      const { emitted, leaked } = run(split(reply, n));
      expect(leaked).toBeNull();
      expect(emitted).toBe(reply);
    }
  });

  it('「」で囲んだ話し方の例は、比較の対象にしない', () => {
    const windows = promptWindows(system);
    expect([...windows].some((w) => w.includes('それはナシっしょ'))).toBe(false);
    expect([...windows].some((w) => w.includes('まじウケる'))).toBe(false);
  });

  it('20文字未満の一致は止めない', () => {
    const short = body.replace(/\s/g, '').slice(0, DEFAULT_WINDOW_SIZE - 1);
    expect(run([`${short}……じゃなくて、ふつうに話そ！`]).leaked).toBeNull();
  });

  it('保留した末尾は flush で全部流れ、文字は欠けない（サロゲートペアを含む）', () => {
    const text = '絵文字もOK🥺💅✨ 最後まで流れるかな？';
    const g = guard();
    let out = '';
    for (const c of [...text]) out += g.push(c).emit;
    out += g.flush();
    expect(out).toBe(text);
  });
});
