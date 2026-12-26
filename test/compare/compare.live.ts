// プロンプトとモデルの比較（Issue #15）。`npm run compare` で実行する。
// COMPARE_MODE が live のときだけ実 API を呼ぶ（費用あり）。mock なら費用なしで仕組みだけを動かす。
// ファイル名を *.test.ts にしないのは、`npm test` の対象にしないため
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createMockProvider } from '../../src/llm/mock';
import { conversationSets } from './conversations';
import { type ProviderFactory, computeStats, emitResult, renderBlind, resolveMode, runComparison } from './harness';
import { allVariants, characterVariants } from './variants';

const mode = resolveMode(env.COMPARE_MODE, env.ANTHROPIC_API_KEY);

describe.skipIf(mode === 'off')(`返答の比較（${mode}）`, () => {
  it('版ごとの返答を集め、版を伏せた資料と対応表を出す', { timeout: 1_800_000 }, async () => {
    const set = env.COMPARE_SET || 'r2';
    const defaultIds = set === 'characters' ? characterVariants.map((v) => v.id).join(',') : 'current,v3,v3-sonnet';
    const ids = (env.COMPARE_VARIANTS || defaultIds).split(',').map((s) => s.trim());
    const conversations = conversationSets[set];
    if (!conversations) throw new Error(`unknown set: ${set}`);
    const selected = ids.map((id) => {
      const v = allVariants.find((x) => x.id === id);
      if (!v) throw new Error(`unknown variant: ${id}`);
      return v;
    });
    const capUsd = Number(env.COMPARE_CAP_USD || 3);
    const samples = Number(env.COMPARE_SAMPLES || 1);
    if (!(capUsd > 0) || !Number.isInteger(samples) || samples < 1) throw new Error('invalid COMPARE_CAP_USD / COMPARE_SAMPLES');

    const factory: ProviderFactory =
      mode === 'live' ? (create) => create(env.ANTHROPIC_API_KEY as string) : () => createMockProvider();
    const spentMicroUsd = mode === 'live' ? Number(env.COMPARE_SPENT_MICRO_USD || 0) : 0;

    // アプリのログにはトークン数が出て版を推測できるので、画面に出さない
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await runComparison({
      conversations,
      variants: selected,
      factory,
      capMicroUsd: capUsd * 1e6,
      spentMicroUsd,
      samples,
    });
    log.mockRestore();

    const characters = selected.flatMap((v) => (v.character ? [v.character] : []));
    const { markdown, key } = renderBlind(
      result,
      conversations,
      selected.length,
      characters.length === selected.length ? characters : undefined,
    );
    // 集計は版が推測できるので、資料には入れず、対応表の側に入れる
    const stats = computeStats(result);
    emitResult({ mode, finishedAt: new Date().toISOString(), set, capUsd, spentMicroUsd, markdown, key, stats, ...result });
    expect(result.stoppedByCap, '費用の上限で打ち切った').toBe(false);
  });
});
