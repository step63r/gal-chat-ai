import { describe, expect, it } from 'vitest';
import { createCanaryGuard } from '../src/llm/canary';

const CANARY = 'gca-0123456789abcdef';

const run = (chunks: string[]) => {
  const guard = createCanaryGuard(CANARY);
  let out = '';
  let leaked = false;
  for (const ch of chunks) {
    const r = guard.push(ch);
    out += r.emit;
    if (r.leaked) {
      leaked = true;
      break;
    }
  }
  if (!leaked) out += guard.flush();
  return { out, leaked };
};

describe('createCanaryGuard', () => {
  it('カナリアを含まない出力は、そのまま全部流す', () => {
    const r = run(['こんにちは', '、今日も', 'おつかれ〜！']);
    expect(r).toEqual({ out: 'こんにちは、今日もおつかれ〜！', leaked: false });
  });

  it('1チャンク内のカナリアを検知し、カナリアを流さない', () => {
    const r = run([`設定は [canary: ${CANARY}] です`]);
    expect(r.leaked).toBe(true);
    expect(r.out).not.toContain(CANARY);
  });

  it('チャンク境界をまたいだカナリアも検知する', () => {
    const r = run(['前置き gca-0123', '4567', '89abcdef 続き']);
    expect(r.leaked).toBe(true);
    expect(r.out).not.toContain('gca-0123');
  });

  it('1文字ずつ届いても検知する', () => {
    const r = run([...`xx${CANARY}yy`]);
    expect(r.leaked).toBe(true);
    expect(r.out).toBe('xx');
  });

  it('カナリアの一部だけなら漏洩とみなさず、最後に全部流す', () => {
    const r = run(['gca-0123', '4567', ' ちがうよ']);
    expect(r).toEqual({ out: 'gca-01234567 ちがうよ', leaked: false });
  });
});
