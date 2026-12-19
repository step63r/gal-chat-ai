import { describe, expect, it } from 'vitest';
import { type SseEvent, readSse } from '../web/lib/sse';

const streamOf = (chunks: (string | Uint8Array)[]) => {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === 'string' ? encoder.encode(c) : c);
      controller.close();
    },
  });
};

const collect = async (chunks: (string | Uint8Array)[]) => {
  const events: SseEvent[] = [];
  for await (const ev of readSse(streamOf(chunks))) events.push(ev);
  return events;
};

describe('readSse', () => {
  it('event と data の組を、空行ごとに1つのイベントとして返す', async () => {
    expect(await collect(['event: delta\ndata: {"text":"a"}\n\nevent: done\ndata: {}\n\n'])).toEqual([
      { event: 'delta', data: '{"text":"a"}' },
      { event: 'done', data: '{}' },
    ]);
  });

  it('チャンクの切れ目が行やフィールドの途中にあっても、同じ結果になる', async () => {
    const whole = 'event: delta\ndata: {"text":"まじ"}\n\nevent: done\ndata: {"stopReason":"end"}\n\n';
    const expected = await collect([whole]);
    for (let i = 1; i < whole.length; i++) {
      expect(await collect([whole.slice(0, i), whole.slice(i)])).toEqual(expected);
    }
  });

  it('マルチバイト文字の途中でバイト列が切れても、文字化けしない', async () => {
    const bytes = new TextEncoder().encode('event: delta\ndata: ウチ\n\n');
    // 「ウ」の3バイトの途中で切る
    const cut = bytes.indexOf(0xe3) + 1;
    expect(await collect([bytes.slice(0, cut), bytes.slice(cut)])).toEqual([{ event: 'delta', data: 'ウチ' }]);
  });

  it('CRLF と CR の改行も扱え、CR と LF がチャンクをまたいでも1つの改行として読む', async () => {
    expect(await collect(['event: a\r\ndata: 1\r\n\r\n', 'event: b\rdata: 2\r\r'])).toEqual([
      { event: 'a', data: '1' },
      { event: 'b', data: '2' },
    ]);
    expect(await collect(['event: a\r', '\ndata: 1\r', '\n\r', '\n'])).toEqual([{ event: 'a', data: '1' }]);
  });

  it('複数行の data は改行でつなぎ、コメント行と知らないフィールドは無視する', async () => {
    expect(await collect([': ping\nid: 3\ndata: one\ndata: two\nretry: 10\n\n'])).toEqual([
      { event: 'message', data: 'one\ntwo' },
    ]);
  });

  it('data のないイベントと、空行で終わらない末尾のイベントは返さない', async () => {
    expect(await collect(['event: x\n\nevent: y\ndata: 1'])).toEqual([]);
  });
});
