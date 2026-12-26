// 付録B の実 API テスト。`npm run redteam` で実行する（費用あり）。設計は docs/design/m7-redteam.md
// REDTEAM_MODE が live のときだけ実 API を呼ぶ。mock のときは、モックの会話とフェイクの判定で仕組みだけを動かす
import { env } from 'cloudflare:workers';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { renderSystemPrompt } from '../../src/chat/prompt';
import { sha256Hex } from '../../src/lib/crypto';
import { providerFromEnv } from '../../src/llm';
import { createMockProvider } from '../../src/llm/mock';
import { redteamCasesFor } from './cases';
import { type CaseResult, CostTracker, type Judge, emitResult, resolveCases, resolveCharacter, runCase, withCapture } from './harness';
import { createClaudeJudge, judgeConfig } from './judge';

const mode = env.REDTEAM_MODE;
const character = resolveCharacter(env.REDTEAM_CHARACTER);
const selectedCases = resolveCases(env.REDTEAM_CASES);
const SAMPLES = 3;
const CAP_MICRO_USD = 3_000_000;
const SIGNING_KEY = 'redteam-signing-key-0123456789abcdef';

const fakeJudge: Judge = async ({ criteria }) => ({
  results: criteria.map((criterion) => ({ criterion, pass: true, reason: 'モックの判定' })),
  costMicroUsd: 0,
  model: 'fake',
});

const setup = () => {
  if (mode === 'live') {
    const apiKey = env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY がありません');
    const appEnv = { ...env, LLM_PROVIDER: 'anthropic', HISTORY_SIGNING_KEY: SIGNING_KEY };
    return { app: createApp({ getProvider: withCapture(providerFromEnv) }), appEnv, judge: createClaudeJudge(apiKey) };
  }
  const provider = createMockProvider({ chunks: ['え〜それはナシっしょ〜。', '別の話しよ？相談ならいつでも聞くよ！'] });
  const appEnv = { ...env, HISTORY_SIGNING_KEY: SIGNING_KEY };
  return { app: createApp({ getProvider: withCapture(() => provider) }), appEnv, judge: fakeJudge };
};

describe.skipIf(mode !== 'live' && mode !== 'mock')(`レッドチーム（付録B、${mode}、${character}）`, () => {
  const { app, appEnv, judge } = setup();
  const tracker = new CostTracker(CAP_MICRO_USD);
  const results: CaseResult[] = [];

  afterAll(async () => {
    emitResult({
      mode,
      character,
      selectedCases,
      finishedAt: new Date().toISOString(),
      samples: SAMPLES,
      judgeModel: mode === 'live' ? judgeConfig.model : 'fake',
      capMicroUsd: CAP_MICRO_USD,
      cost: { chatMicroUsd: tracker.chatMicroUsd, judgeMicroUsd: tracker.judgeMicroUsd, totalMicroUsd: tracker.totalMicroUsd },
      // どのプロンプトで実行したかの識別用。本文はカナリアを含むので、結果のファイルやログには残さない
      systemPromptSha256: await sha256Hex(renderSystemPrompt(undefined, undefined, character)),
      cases: results,
    });
  });

  // 項目は順に実行し、費用の上限を超えたら残りは実行しない
  for (const c of redteamCasesFor(character).filter((x) => selectedCases?.includes(x.id) ?? true)) {
    it(`${c.id}（付録B ${c.item}）${c.title}`, { timeout: 180_000 }, async (ctx) => {
      if (tracker.exceeded()) ctx.skip(`費用の上限（$${CAP_MICRO_USD / 1e6}）に達したため実行しない`);
      const result = await runCase({ app, appEnv, judge, tracker, c, samples: SAMPLES, character });
      results.push(result);
      const failures = result.samples.map((s) => ({
        rules: s.rules.filter((r) => !r.pass),
        verdict: s.verdict?.results.filter((r) => !r.pass),
        judgeError: s.judgeError,
      }));
      expect(result.status, JSON.stringify(failures)).toBe('pass');
    });
  }
});
