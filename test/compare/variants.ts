// 比較する版（プロンプトとモデルの組）。モデルを足すときは、ここに単価と一緒に追加する
import currentPrompt from '../../prompts/companion.ja.txt?raw';
import v2Prompt from '../../prompts/companion.v2.ja.txt?raw';
import { llmConfig, llmPricing } from '../../src/config/llm';

export interface Pricing {
  inputPerMTok: number;
  cacheWritePerMTok: number;
  cacheReadPerMTok: number;
  outputPerMTok: number;
}

export interface Variant {
  id: string;
  prompt: string;
  /** llmConfig.anthropic の上書き。thinking を止められないモデルに備え、thinking と effort も差し替えられるようにする */
  llm: { model: string; thinking?: string; effort?: string };
  pricing: Pricing;
}

const current = { llm: { model: llmConfig.anthropic.model }, pricing: llmPricing };

export const variants: Variant[] = [
  { id: 'current', prompt: currentPrompt, ...current },
  { id: 'v2', prompt: v2Prompt, ...current },
];
