import { describe, expect, it } from 'vitest';
import { providerFromEnv } from '../src/llm';

describe('providerFromEnv', () => {
  it('未設定ならモック（実 API を呼ばない）', () => {
    expect(providerFromEnv({})?.name).toBe('mock');
  });

  it('"anthropic" でも API キーがなければ null（利用不可）', () => {
    expect(providerFromEnv({ LLM_PROVIDER: 'anthropic' })).toBeNull();
  });

  it('"anthropic" と API キーがそろえば Anthropic プロバイダ', () => {
    expect(providerFromEnv({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'dummy' })?.name).toBe('anthropic');
  });

  it('未知の値は null（黙ってモックや実 API にしない）', () => {
    expect(providerFromEnv({ LLM_PROVIDER: 'openai' })).toBeNull();
  });
});
