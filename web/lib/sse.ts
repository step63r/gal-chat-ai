// 会話 API の SSE を読む。EventSource は POST を送れないので、fetch の本文（ReadableStream）を自前で解析する。
// 形式は HTML Living Standard の「server-sent events」の解釈規則に合わせる（使う範囲だけ：event / data / コメント）

export interface SseEvent {
  event: string;
  data: string;
}

export async function* readSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let dataLines: string[] = [];

  const takeLine = (line: string): SseEvent | null => {
    if (line === '') {
      // 空行で1つのイベントが終わる。data のないイベントは捨てる
      const ev = dataLines.length > 0 ? { event: event || 'message', data: dataLines.join('\n') } : null;
      event = '';
      dataLines = [];
      return ev;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
    return null;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (;;) {
        const m = /\r\n|\r|\n/.exec(buffer);
        if (!m) break;
        // チャンクが \r で終わっていると、次のチャンクの先頭の \n と組で1つの改行かもしれないので待つ
        if (m[0] === '\r' && m.index === buffer.length - 1 && !done) break;
        const line = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        const ev = takeLine(line);
        if (ev) yield ev;
      }
      if (done) {
        // 末尾に空行のないまま終わった、途中のイベントは捨てる（仕様どおり）
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
