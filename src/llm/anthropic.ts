import Anthropic from '@anthropic-ai/sdk';
import { llmConfig } from '../config/llm';
import { type ChatEvent, type ChatRequest, LlmError, type LlmProvider, type StopReason } from './types';

const mapStopReason = (reason: Anthropic.StopReason | null): StopReason => {
  switch (reason) {
    case 'end_turn':
      return 'end';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    default:
      return 'other';
  }
};

const toLlmError = (err: unknown): LlmError => {
  // サブクラスから先に判定する（APIConnectionTimeoutError は APIConnectionError の子）
  if (err instanceof Anthropic.APIUserAbortError) return new LlmError('aborted', 'request aborted');
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new LlmError('timeout', err.message);
  if (err instanceof Anthropic.RateLimitError) return new LlmError('rate_limited', err.message);
  if (err instanceof Anthropic.APIError && err.status === 529) return new LlmError('overloaded', err.message);
  if (err instanceof Anthropic.APIError) return new LlmError('upstream', `status=${err.status} ${err.message}`);
  return new LlmError('upstream', err instanceof Error ? err.message : String(err));
};

export const createAnthropicProvider = (apiKey: string): LlmProvider => {
  const cfg = llmConfig.anthropic;
  const client = new Anthropic({ apiKey, timeout: cfg.timeoutMs, maxRetries: cfg.maxRetries });

  return {
    name: 'anthropic',
    async *streamChat(req: ChatRequest): AsyncIterable<ChatEvent> {
      const stream = client.messages.stream(
        {
          model: cfg.model,
          max_tokens: req.maxOutputTokens,
          thinking: { type: cfg.thinking },
          output_config: { effort: cfg.effort },
          // 最後のブロックまで自動でキャッシュする。同じ会話の次の往復では、前回までの部分が
          // キャッシュ読み取り（入力単価の 0.1 倍）になる。512 トークン未満なら黙ってキャッシュされない。
          cache_control: { type: 'ephemeral' },
          // ユーザ由来の文字列はシステムプロンプトに入れず、必ず messages 側に置く（5.3章）
          // 自動キャッシュの区切りは会話の末尾にしか置かれず、新しい会話ではシステムプロンプトが毎回
          // キャッシュ書き込み（1.25 倍）になる。全会話で共通の部分として、ここにも区切りを置く。
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: req.messages,
        },
        { signal: req.signal },
      );

      try {
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text };
          }
        }
        const final = await stream.finalMessage();
        yield {
          type: 'end',
          stopReason: mapStopReason(final.stop_reason),
          usage: {
            inputTokens: final.usage.input_tokens,
            outputTokens: final.usage.output_tokens,
            cacheReadInputTokens: final.usage.cache_read_input_tokens ?? 0,
            cacheCreationInputTokens: final.usage.cache_creation_input_tokens ?? 0,
          },
        };
      } catch (err) {
        throw toLlmError(err);
      } finally {
        // 呼び出し側が途中で読むのをやめた場合も、上流の生成を止めて出力トークンの課金を止める
        stream.abort();
      }
    },
  };
};
