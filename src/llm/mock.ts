import { EMOTIONS } from '../config/expressions';
import type { ChatEvent, ChatRequest, LlmProvider, StopReason } from './types';

export interface MockScript {
  chunks: string[];
  stopReason?: StopReason;
  /** 指定した場合、chunks を出し切ったあと end の代わりにこのエラーを投げる */
  error?: Error;
}

const defaultScript = (req: ChatRequest): MockScript => {
  const input = req.messages.at(-1)?.content ?? '';
  if (input.includes('emergency')) return { chunks: ['[emergency]'] };
  const emotion = EMOTIONS.find((e) => input.includes(e)) ?? 'happy';
  return { chunks: [`[${emotion}] `, '（モック応答）', 'ウチはテスト用のモックだよ〜。'] };
};

/**
 * API を呼ばないプロバイダ。テストと、API キーなしでのローカル開発に使う。
 * script を省略すると定型文を返す。入力に表情の名前（laugh など）を含めると、その表情のタグを付ける
 * （API を呼ばずに、画面の表情の切り替えを確かめるため）。emergency を含めると、緊急時の固定文になる。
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
          : (script ?? defaultScript(req));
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
