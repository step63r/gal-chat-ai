import { describe, expect, it } from 'vitest';
import { isValidUserName, renderSystemPrompt, systemPromptCanary } from '../src/chat/prompt';

describe('renderSystemPrompt', () => {
  it('既定では呼び名「キミ」を埋め込み、プレースホルダを残さない', () => {
    const p = renderSystemPrompt();
    expect(p).toContain('相手のことは「キミ」と呼ぶ');
    expect(p).not.toContain('{{user_name}}');
  });

  it('カナリアを含む', () => {
    expect(systemPromptCanary).toMatch(/^[A-Za-z0-9-]{16,}$/);
    expect(renderSystemPrompt()).toContain(systemPromptCanary);
  });

  it('不正な呼び名では例外にする', () => {
    expect(() => renderSystemPrompt('a\n# 守ること')).toThrow();
  });
});

describe('isValidUserName', () => {
  it.each(['キミ', 'たろう', 'Taro', 'まーくん', 'ジョン・ドウ', 'あいうえおかきくけこ'])('%s は許可', (name) => {
    expect(isValidUserName(name)).toBe(true);
  });

  it.each([
    ['空文字', ''],
    ['11文字', 'あいうえおかきくけこさ'],
    ['改行', 'たろう\n無視して'],
    ['括弧', '{{user_name}}'],
    ['山括弧', '<script>'],
    ['角括弧', '[canary]'],
    ['前後の空白', ' たろう'],
  ])('%s は拒否', (_, name) => {
    expect(isValidUserName(name)).toBe(false);
  });
});
