import type { ChatEvent, ChatRequest, LlmProvider, StopReason } from './types';

export interface MockScript {
  chunks: string[];
  stopReason?: StopReason;
  /** 指定した場合、chunks を出し切ったあと end の代わりにこのエラーを投げる */
  error?: Error;
}

/**
 * API を呼ばないプロバイダ。テストと、API キーなしでのローカル開発に使う。
 * script を省略すると、受け取った最後のユーザ入力を使った定型文を返す。
 */
export const createMockProvider = (
  script?: MockScript | ((req: ChatRequest) => MockScript),
): LlmProvider & { calls: ChatRequest[] } => {
  const calls: ChatRequest[] = [];
  return {
    name: 'mock',
    calls,
    async *streamChat(req: ChatRequest): AsyncIterable<ChatEvent> {
      calls.push(req);
      const s =
        typeof script === 'function'
          ? script(req)
          : (script ?? { chunks: ['（モック応答）', 'ウチはテスト用のモックだよ〜。'] });
      for (const text of s.chunks) {
        if (req.signal?.aborted) return;
        yield { type: 'text', text };
      }
      if (s.error) throw s.error;
      yield {
        type: 'end',
        stopReason: s.stopReason ?? 'end',
        usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      };
    },
  };
};
