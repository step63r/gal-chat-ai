// LLM 呼び出しに関する設定値。価格改定・モデル変更のときはここだけを直す。
// 1往復の最大コストは「入力の上限（システムプロンプト＋履歴＋今回の入力）」と
// maxOutputTokens で決まる。

export const llmConfig = {
  anthropic: {
    model: 'claude-haiku-5-5',
    // Haiku 5.5 は既定で thinking が有効で、thinking も出力トークンとして課金され max_tokens を消費する。
    // 無効にして max_tokens をそのまま「返答の長さの上限」にし、1往復のコストを固定的に抑える。
    // Haiku 5.5 で disabled が使えるのは effort が low / medium / high のときだけ。
    thinking: 'disabled',
    effort: 'medium',
    // SDK の既定（タイムアウト10分・リトライ2回）はチャットには長すぎ、リトライはコストも増やす。
    timeoutMs: 30_000,
    maxRetries: 1,
  },
  // 返答は「数文〜十数文」の想定。日本語で 600 トークンはおおよそ 600〜900 文字。
  maxOutputTokens: 600,
} as const;

// 費用の見積もりに使う単価（マイクロドル / 100万トークン）。Haiku 5.5、プロンプトが10万トークン以下の場合の公式の価格
// （platform.claude.com の prompt-caching の料金表、2026-12-19 に確認）。日次予算の判定に使う
export const llmPricing = {
  inputPerMTok: 100_000,
  // cache_control は ephemeral（5分）なので、5分のキャッシュ書き込みの単価
  cacheWritePerMTok: 125_000,
  cacheReadPerMTok: 10_000,
  outputPerMTok: 500_000,
  // 使用量が分からない往復（途中の切断・上流のエラー）に数える費用。入力の上限（約1万3,400トークン）をすべて
  // キャッシュ書き込みの単価で、出力の上限 600 トークンを出力の単価で数えると約 1,975 なので、余裕を持たせた値
  maxCostPerChatMicroUsd: 2_500,
} as const;

export const chatLimits = {
  // 1メッセージの入力文字数の上限（超えたら拒否する）
  maxInputChars: 1_000,
  // 履歴として LLM に渡すメッセージ数の上限（user と assistant の合計）。超えた分は古い順に捨てる
  maxHistoryMessages: 20,
  // 履歴の合計文字数の上限。超えた分は古い順に捨てる
  maxHistoryChars: 8_000,
  // クライアントが送ってくる履歴 1 件あたりの文字数の上限（超えたら拒否する）。
  // assistant の返答は maxOutputTokens で頭打ちになるので、それより十分大きい値にする
  maxHistoryItemChars: 3_000,
  // クライアントが送ってくる履歴の件数の上限（超えたら拒否する）。切り捨て前の不正に大きな入力を弾くため
  maxHistoryItemsAccepted: 100,
} as const;

export const personaConfig = {
  defaultUserName: 'キミ',
  // システムプロンプトに埋め込むので、長さと文字種を絞る（5.3章）
  userNameMaxLength: 10,
} as const;
