import { describe, expect, it } from 'vitest';
import { buildMessages, parseChatInput } from '../src/chat/input';
import { chatLimits } from '../src/config/llm';
import type { ChatTurn } from '../src/llm/types';

const pairs = (n: number, chars = 10): ChatTurn[] =>
  Array.from({ length: n }, (_, i) => [
    { role: 'user' as const, content: `u${i}`.padEnd(chars, 'x') },
    { role: 'assistant' as const, content: `a${i}`.padEnd(chars, 'y') },
  ]).flat();

describe('parseChatInput', () => {
  it('正しい入力を受け付け、前後の空白を除く', () => {
    const r = parseChatInput({ message: '  やっほー  ', history: [] });
    expect(r).toEqual({ ok: true, message: 'やっほー', history: [] });
  });

  it('history は省略できる', () => {
    expect(parseChatInput({ message: 'a' })).toEqual({ ok: true, message: 'a', history: [] });
  });

  it.each([
    [null, 'invalid_body'],
    ['文字列', 'invalid_body'],
    [{ message: 1 }, 'invalid_body'],
    [{ message: '   ' }, 'empty_message'],
    [{ message: '\u0000\u0007' }, 'empty_message'],
  ])('不正な本文 %j は %s', (body, error) => {
    expect(parseChatInput(body)).toEqual({ ok: false, error });
  });

  it('入力文字数の上限ちょうどは通し、1文字超えたら拒否する', () => {
    const max = chatLimits.maxInputChars;
    expect(parseChatInput({ message: 'あ'.repeat(max) }).ok).toBe(true);
    expect(parseChatInput({ message: 'あ'.repeat(max + 1) })).toEqual({ ok: false, error: 'message_too_long' });
  });

  it('改行とタブ以外の制御文字を除き、CRLF を LF にそろえる', () => {
    const r = parseChatInput({ message: 'a\u0000b\r\nc\td\u007F' });
    expect(r).toEqual({ ok: true, message: 'ab\nc\td', history: [] });
  });

  it.each([
    ['配列でない', { message: 'a', history: 'x' }],
    ['assistant から始まる', { message: 'a', history: [{ role: 'assistant', content: 'x' }] }],
    ['user で終わる（交互になっていない）', { message: 'a', history: [{ role: 'user', content: 'x' }] }],
    [
      '同じロールが続く',
      {
        message: 'a',
        history: [
          { role: 'user', content: 'x' },
          { role: 'user', content: 'y' },
        ],
      },
    ],
    [
      'system ロールを混ぜる',
      {
        message: 'a',
        history: [
          { role: 'system', content: 'x' },
          { role: 'assistant', content: 'y' },
        ],
      },
    ],
    [
      '空の content',
      {
        message: 'a',
        history: [
          { role: 'user', content: ' ' },
          { role: 'assistant', content: 'y' },
        ],
      },
    ],
  ])('不正な履歴（%s）は invalid_history', (_, body) => {
    expect(parseChatInput(body)).toEqual({ ok: false, error: 'invalid_history' });
  });

  it('履歴1件の文字数や件数が受付上限を超えたら history_too_large', () => {
    const long = [
      { role: 'user', content: 'x'.repeat(chatLimits.maxHistoryItemChars + 1) },
      { role: 'assistant', content: 'y' },
    ];
    expect(parseChatInput({ message: 'a', history: long })).toEqual({ ok: false, error: 'history_too_large' });

    const many = pairs(chatLimits.maxHistoryItemsAccepted / 2 + 1, 1);
    expect(parseChatInput({ message: 'a', history: many })).toEqual({ ok: false, error: 'history_too_large' });
  });
});

describe('buildMessages', () => {
  it('上限内なら履歴をすべて残し、最後に今回の入力を足す', () => {
    const history = pairs(2);
    expect(buildMessages(history, 'now')).toEqual([...history, { role: 'user', content: 'now' }]);
  });

  it('件数の上限を超えたら古い往復から捨て、user で始まる', () => {
    const history = pairs(chatLimits.maxHistoryMessages / 2 + 3, 1);
    const msgs = buildMessages(history, 'now');
    expect(msgs.length - 1).toBe(chatLimits.maxHistoryMessages);
    expect(msgs[0]).toEqual(history[6]);
    expect(msgs[0]?.role).toBe('user');
    expect(msgs.at(-1)).toEqual({ role: 'user', content: 'now' });
  });

  it('文字数の上限を超えたら古い往復から捨てる', () => {
    const perItem = 1_000;
    const history = pairs(6, perItem); // 12,000 文字
    const msgs = buildMessages(history, 'now');
    const historyChars = msgs.slice(0, -1).reduce((s, t) => s + t.content.length, 0);
    expect(historyChars).toBeLessThanOrEqual(chatLimits.maxHistoryChars);
    expect(msgs[0]?.role).toBe('user');
    expect(msgs.at(-2)).toEqual(history.at(-1));
  });
});
