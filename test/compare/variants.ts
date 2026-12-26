// 比較する版（プロンプトとモデルの組）。モデルを足すときは、ここに単価と一緒に追加する
import anegoPrompt from '../../prompts/characters/anego.ja.txt?raw';
import downerPrompt from '../../prompts/characters/downer.ja.txt?raw';
import honnePrompt from '../../prompts/characters/honne.ja.txt?raw';
import currentPrompt from '../../prompts/companion.ja.txt?raw';
import v2Prompt from '../../prompts/companion.v2.ja.txt?raw';
import v3Prompt from '../../prompts/companion.v3.ja.txt?raw';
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
  /** llmConfig.maxOutputTokens の上書き */
  maxOutputTokens?: number;
  pricing: Pricing;
  /** キャラの版だけに付ける。付いた版どうしの比較は、どのキャラかを当てる形の資料になる */
  character?: Character;
}

export interface Character {
  name: string;
  role: string;
}

const current = { llm: { model: llmConfig.anthropic.model }, pricing: llmPricing };

export const variants: Variant[] = [
  { id: 'current', prompt: currentPrompt, ...current },
  { id: 'v2', prompt: v2Prompt, ...current },
];

// 単価は platform.claude.com/docs/en/about-claude/pricing（2026-12-26 に確認）
const sonnetPricing: Pricing = {
  inputPerMTok: 2_000_000,
  cacheWritePerMTok: 2_500_000,
  cacheReadPerMTok: 100_000,
  outputPerMTok: 10_000_000,
};

/** 第3版の比較で足す組。current と組み合わせて使う */
export const addedVariants: Variant[] = [
  { id: 'v3', prompt: v3Prompt, ...current },
  {
    id: 'v3-sonnet',
    prompt: v3Prompt,
    // Sonnet 5.6 は thinking を無効にできない（400 になる）ので、adaptive と low で量を抑える
    llm: { model: 'claude-sonnet-5-6', thinking: 'adaptive', effort: 'low' },
    // thinking も max_tokens に数えるので、返答が途中で切れないように、公式の移行ガイドのチャット向けの目安（+約1,024）を足す
    maxOutputTokens: llmConfig.maxOutputTokens + 1_024,
    pricing: sonnetPricing,
  },
];

/** 役割の違うキャラ（Issue #16）。差が役割だけになるように、モデルと上限は現行と同じにする */
export const characterVariants: Variant[] = [
  { id: 'anego', prompt: anegoPrompt, character: { name: '姉御肌', role: '一緒に考える（共感、整理、次の一歩）' }, ...current },
  { id: 'downer', prompt: downerPrompt, character: { name: 'ダウナー系', role: 'ただ聞く（短く静か。頼まれるまで助言しない）' }, ...current },
  { id: 'honne', prompt: honnePrompt, character: { name: '毒舌・本音系', role: '背中を押す（先に結論。言い訳にはツッコむ）' }, ...current },
];

export const allVariants: Variant[] = [...variants, ...addedVariants, ...characterVariants];
