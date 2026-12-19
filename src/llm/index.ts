import { createAnthropicProvider } from './anthropic';
import { createMockProvider } from './mock';
import type { LlmProvider } from './types';

export interface LlmEnv {
  LLM_PROVIDER?: string;
  ANTHROPIC_API_KEY?: string;
}

/**
 * 環境変数からプロバイダを選ぶ。設定が不正なら null を返し、呼び出し側で「利用不可」にする。
 * 実 API を呼ぶのは LLM_PROVIDER が明示的に "anthropic" のときだけ（既定はモックで、課金が発生しない）。
 */
export const providerFromEnv = (env: LlmEnv): LlmProvider | null => {
  switch (env.LLM_PROVIDER ?? 'mock') {
    case 'mock':
      return createMockProvider();
    case 'anthropic':
      return env.ANTHROPIC_API_KEY ? createAnthropicProvider(env.ANTHROPIC_API_KEY) : null;
    default:
      return null;
  }
};

export type { ChatEvent, ChatRequest, ChatTurn, LlmProvider, StopReason, Usage } from './types';
export { LlmError } from './types';
