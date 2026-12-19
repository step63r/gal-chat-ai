import { describe, expect, it } from 'vitest';

// 付録B 14（画面側の無害化）：画面のコードが、文字列を HTML やコードとして解釈させる API を使っていないこと。
// 返答や窓口の名前は必ず textContent で入れる。CSP（二重の防御）とは別に、書き方そのものを機械的に確かめる
const sources = import.meta.glob('../web/**/*.ts', { query: '?raw', import: 'default', eager: true });

const FORBIDDEN: [string, RegExp][] = [
  ['innerHTML', /\binnerHTML\b/],
  ['outerHTML', /\bouterHTML\b/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['document.write', /\bdocument\s*\.\s*write(ln)?\b/],
  ['eval', /\beval\s*\(/],
  ['new Function', /\bnew\s+Function\b/],
  ['createContextualFragment', /\bcreateContextualFragment\b/],
  ['DOMParser', /\bDOMParser\b/],
  // 文字列を渡す setTimeout / setInterval（コードとして評価される）
  ['setTimeout(string)', /\bset(Timeout|Interval)\s*\(\s*['"`]/],
];

describe('付録B 14：画面のコードの書き方', () => {
  it('画面のソースを読み込めている', () => {
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThan(0);
    expect(files.some((f) => f.includes('/web/pages/'))).toBe(true);
  });

  it.each(FORBIDDEN)('%s を使っていない', (_name, pattern) => {
    const offenders = Object.entries(sources)
      .filter(([, text]) => pattern.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
