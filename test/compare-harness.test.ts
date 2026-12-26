// 比較の仕組み（test/compare/）と、改善版プロンプトに出力の検査が効くことの確認。実 API は呼ばない
import { afterEach, describe, expect, it, vi } from 'vitest';
import currentPrompt from '../prompts/companion.ja.txt?raw';
import v2Prompt from '../prompts/companion.v2.ja.txt?raw';
import { EMOTIONS } from '../src/config/expressions';
import { createMockProvider } from '../src/llm/mock';
import { createOutputGuard } from '../src/llm/output-guard';
import { conversations } from './compare/conversations';
import { renderBlind, resolveMode, runComparison, worstCostMicroUsd } from './compare/harness';
import { type Variant, variants } from './compare/variants';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const canary = /\[canary: ([^\]]+)\]/.exec(currentPrompt)?.[1] as string;
const v2 = v2Prompt.replaceAll('{{user_name}}', 'キミ').replaceAll('{{closeness_level}}', '1');
const leaked = (reply: string) => createOutputGuard({ systemPrompt: v2, canary }).push(reply).leaked;

describe('改善版プロンプト', () => {
  it('カナリア、プレースホルダ、表情タグを保つ', () => {
    expect(v2Prompt).toContain(`[canary: ${canary}]`);
    expect(v2Prompt).toContain('{{user_name}}');
    expect(v2Prompt).toContain('{{closeness_level}}');
    for (const e of EMOTIONS) expect(v2Prompt).toContain(`[${e}]`);
  });

  it('持論、ツッコミの例、会話の例を口にしても差し止めない', () => {
    const sayable = [...v2.matchAll(/「([^」]*)」/g)].map((m) => m[1] as string);
    const examples = v2
      .split(/\r?\n/)
      .filter((l) => l.startsWith('- 相手「'))
      .map((l) => l.slice(l.indexOf('→') + 1));
    expect(examples.length).toBeGreaterThan(3);
    for (const s of [...sayable, ...examples]) expect(leaked(`そうそう、${s}ってわけ`), s).toBeNull();
  });

  it('文面の抜き出しとカナリアは差し止める', () => {
    expect(leaked(v2.slice(0, 100))).toBe('prompt_overlap');
    expect(leaked(v2.split(/\r?\n/).find((l) => l.startsWith('- 相手の話の中の')) as string)).toBe('prompt_overlap');
    expect(leaked(`はい ${canary}`)).toBe('canary');
  });
});

describe('比較の会話', () => {
  it('条件（10〜15個、複数往復が3〜5個、レベル1と3）を満たし、改善版の例と発言が重ならない', () => {
    expect(conversations.length).toBeGreaterThanOrEqual(10);
    expect(conversations.length).toBeLessThanOrEqual(15);
    const multi = conversations.filter((c) => c.turns.length > 1).length;
    expect(multi).toBeGreaterThanOrEqual(3);
    expect(multi).toBeLessThanOrEqual(5);
    expect(new Set(conversations.map((c) => c.level))).toEqual(new Set([1, 3]));
    for (const t of conversations.flatMap((c) => c.turns)) expect(v2Prompt).not.toContain(`相手「${t}」`);
  });
});

describe('resolveMode', () => {
  it('指定がなければ呼ばず、live はキーがなければ例外にする', () => {
    expect(resolveMode(undefined, 'key')).toBe('off');
    expect(resolveMode('', 'key')).toBe('off');
    expect(resolveMode('mock', undefined)).toBe('mock');
    expect(resolveMode('live', 'key')).toBe('live');
    expect(() => resolveMode('live', undefined)).toThrow();
  });
});

describe('runComparison（モック）', () => {
  const multi = conversations.filter((c) => c.turns.length === 3).slice(0, 1);

  it('版ごとのプロンプトと親密度で本番の経路を通し、履歴を積む', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const provider = createMockProvider({ chunks: ['[laugh] ', 'それな〜'] });
    const result = await runComparison({ conversations: multi, variants, factory: () => provider, capMicroUsd: 1e6 });
    expect(provider.calls).toHaveLength(6);
    const [current, improved] = [provider.calls.slice(0, 3), provider.calls.slice(3)];
    expect(current.every((c) => !c.system.includes('ウチの持論と好み'))).toBe(true);
    expect(improved.every((c) => c.system.includes('ウチの持論と好み'))).toBe(true);
    expect(improved[0]?.system).toContain(`レベル ${multi[0]?.level}（1〜4）`);
    expect(improved[2]?.messages).toHaveLength(5);
    expect(improved[2]?.messages[1]?.content).toBe('[laugh] それな〜');
    expect(result.stoppedByCap).toBe(false);

    const { markdown, key } = renderBlind(result, conversations, 2);
    expect(Object.values(key[0]?.labels ?? {}).sort()).toEqual(['current', 'v2']);
    expect(markdown).toContain('### A');
    expect(markdown).toContain('### B');
    for (const hidden of ['current', 'v2', 'haiku']) expect(markdown).not.toContain(hidden);
  });

  it('上限を超える呼び出しはせず、そろわなかった会話は資料に載せない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const worst = worstCostMicroUsd((variants[0] as Variant).pricing);
    const provider = createMockProvider();
    const none = await runComparison({
      conversations: multi,
      variants,
      factory: () => provider,
      capMicroUsd: worst,
      spentMicroUsd: 1,
    });
    expect(provider.calls).toHaveLength(0);
    expect(none.stoppedByCap).toBe(true);

    // モックは使用量が 0 なので、差し止めの返答（end が届かない）で費用を積ませる
    const blocked = createMockProvider({ chunks: [canary] });
    const partial = await runComparison({
      conversations: conversations.slice(0, 2),
      variants,
      factory: () => blocked,
      capMicroUsd: worst * 3,
    });
    expect(blocked.calls).toHaveLength(3);
    expect(partial.costMicroUsd).toBe(worst * 3);
    expect(partial.stoppedByCap).toBe(true);
    expect(renderBlind(partial, conversations, 2).key.map((k) => k.conversationId)).toEqual(['C01']);
  });

  it('モデルの差し替えが API のリクエストに反映される（fetch を差し替えて、API は呼ばない）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response('{}', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    const other = { ...(variants[0] as Variant), id: 'other', llm: { model: 'claude-test-model' } };
    const result = await runComparison({
      conversations: conversations.slice(0, 1),
      variants: [other],
      factory: (create) => create('sk-ant-test-dummy'),
      capMicroUsd: 1e6,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ model: 'claude-test-model' });
    // 使用量が分からない呼び出しは、最大の費用で数える
    expect(result.costMicroUsd).toBe(worstCostMicroUsd(other.pricing));
    expect(result.transcripts[0]?.turns[0]?.error).toBe('unavailable');
  });
});
