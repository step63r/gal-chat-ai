// プロバイダ非依存の LLM インタフェース。
// アプリ側はこの型だけに依存し、Anthropic SDK の型を直接扱わない（将来のプロバイダ差し替えのため）。

export type ChatRole = 'user' | 'assistant';

export interface ChatTurn {
  role: ChatRole;
  content: string;
}

export interface ChatRequest {
  system: string;
  /** user で始まり user で終わる、交互の並び */
  messages: ChatTurn[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export type StopReason = 'end' | 'max_tokens' | 'refusal' | 'other';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'end'; stopReason: StopReason; usage: Usage };

export interface LlmProvider {
  readonly name: string;
  /** 正常終了時は最後に必ず 1 回 end を返す。失敗時は LlmError を投げる */
  streamChat(req: ChatRequest): AsyncIterable<ChatEvent>;
}

export type LlmErrorKind = 'rate_limited' | 'overloaded' | 'timeout' | 'aborted' | 'upstream';

/** プロバイダ固有のエラーをこの型に変換して投げる。message は内部ログ用で、クライアントには出さない */
export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}
