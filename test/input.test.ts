import { describe, expect, it } from 'vitest';
import { buildMessages, parseChatInput } from '../src/chat/input';
import { chatLimits } from '../src/config/llm';
import type { ChatTurn } from '../src/llm/types';

const RID = '0b6c3a7e-1f2d-4c5b-9a8e-7d6c5b4a3f21';

const pairs = (n: number, chars = 10): ChatTurn[] =>
  Array.from({ length: n }, (_, i) => [
    { role: 'user' as const, content: `u${i}`.padEnd(chars, 'x') },
    { role: 'assistant' as const, content: `a${i}`.padEnd(chars, 'y') },
  ]).flat();

// parseChatInput に送る形（assistant には sig が必要）
const signed = (turns: ChatTurn[]) => turns.map((t) => (t.role === 'assistant' ? { ...t, sig: 'v1.x' } : t));

describe('parseChatInput', () => {
  it('正しい入力を受け付け、前後の空白を除く', () => {
    const r = parseChatInput({ requestId: RID, message: '  やっほー  ', history: [] });
    expect(r).toEqual({ ok: true, requestId: RID, message: 'やっほー', history: [], signatures: [] });
  });

  it('requestId は小文字にそろえる', () => {
    const r = parseChatInput({ requestId: RID.toUpperCase(), message: 'a' });
    expect(r.ok && r.requestId).toBe(RID);
  });

  it('history は省略できる', () => {
    expect(parseChatInput({ requestId: RID, message: 'a' })).toEqual({ ok: true, requestId: RID, message: 'a', history: [], signatures: [] });
  });

  it.each([
    [null, 'invalid_body'],
    ['文字列', 'invalid_body'],
    [{ message: 1 }, 'invalid_body'],
    [{ requestId: RID, message: '   ' }, 'empty_message'],
    [{ requestId: RID, message: '\u0000\u0007' }, 'empty_message'],
    [{ message: 'a' }, 'invalid_request_id'],
    [{ requestId: 'not-a-uuid', message: 'a' }, 'invalid_request_id'],
    [{ requestId: 123, message: 'a' }, 'invalid_request_id'],
  ])('不正な本文 %j は %s', (body, error) => {
    expect(parseChatInput(body)).toEqual({ ok: false, error });
  });

  it('入力文字数の上限ちょうどは通し、1文字超えたら拒否する', () => {
    const max = chatLimits.maxInputChars;
    expect(parseChatInput({ requestId: RID, message: 'あ'.repeat(max) }).ok).toBe(true);
    expect(parseChatInput({ requestId: RID, message: 'あ'.repeat(max + 1) })).toEqual({ ok: false, error: 'message_too_long' });
  });

  it('改行とタブ以外の制御文字を除き、CRLF を LF にそろえる', () => {
    const r = parseChatInput({ requestId: RID, message: 'a\u0000b\r\nc\td\u007F' });
    expect(r).toEqual({ ok: true, requestId: RID, message: 'ab\nc\td', history: [], signatures: [] });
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
          { role: 'assistant', content: 'y', sig: 'v1.x' },
        ],
      },
    ],
    [
      '空の content',
      {
        message: 'a',
        history: [
          { role: 'user', content: ' ' },
          { role: 'assistant', content: 'y', sig: 'v1.x' },
        ],
      },
    ],
  ])('不正な履歴（%s）は invalid_history', (_, body) => {
    expect(parseChatInput({ requestId: RID, ...body })).toEqual({ ok: false, error: 'invalid_history' });
  });

  it('履歴1件の文字数や件数が受付上限を超えたら history_too_large', () => {
    const long = [
      { role: 'user', content: 'x'.repeat(chatLimits.maxHistoryItemChars + 1) },
      { role: 'assistant', content: 'y', sig: 'v1.x' },
    ];
    expect(parseChatInput({ requestId: RID, message: 'a', history: long })).toEqual({ ok: false, error: 'history_too_large' });

    const many = signed(pairs(chatLimits.maxHistoryItemsAccepted / 2 + 1, 1));
    expect(parseChatInput({ requestId: RID, message: 'a', history: many })).toEqual({ ok: false, error: 'history_too_large' });
  });

  it('署名つきの履歴を受け付け、往復ごとの署名を順に返す', () => {
    const r = parseChatInput({
      requestId: RID,
      message: 'now',
      history: [
        { role: 'user', content: 'u0' },
        { role: 'assistant', content: 'a0', sig: 'v1.s0' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1', sig: 'v1.s1' },
      ],
    });
    expect(r).toEqual({ ok: true, requestId: RID, message: 'now', history: pairs(2, 2), signatures: ['v1.s0', 'v1.s1'] });
  });

  it.each([
    ['sig なし', {}],
    ['sig が文字列でない', { sig: 1 }],
    ['sig が空', { sig: '' }],
    ['sig が長すぎる', { sig: 'x'.repeat(129) }],
  ])('assistant の %s は invalid_history', (_, extra) => {
    const history = [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a', ...extra }];
    expect(parseChatInput({ requestId: RID, message: 'm', history })).toEqual({ ok: false, error: 'invalid_history' });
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
