// プロンプトとモデルの比較（Issue #15）の実行部分。実 API（compare.live.ts）と、仕組みの確認（モック）の両方から使う
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { createSession } from '../../src/auth/session';
import { llmConfig } from '../../src/config/llm';
import { sha256Hex } from '../../src/lib/crypto';
import type { LlmProvider, Usage } from '../../src/llm/types';
import { createTestUser } from '../helpers/db';
import type { Conversation } from './conversations';
import type { Character, Pricing, Variant } from './variants';

export type CompareMode = 'live' | 'mock' | 'off';

/** 実 API を呼ぶには、明示的な指定と API キーの両方を必要にする */
export const resolveMode = (mode: string | undefined, apiKey: string | undefined): CompareMode => {
  if (mode === 'mock') return 'mock';
  if (mode !== 'live') return 'off';
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY がありません');
  return 'live';
};

// 費用が分からない呼び出し（切断・差し止め）に数える入力の量。入力の上限（約1万トークン）に余裕を持たせる
const WORST_INPUT_TOKENS = 12_000;

export const worstCostMicroUsd = (p: Pricing, maxOutputTokens: number = llmConfig.maxOutputTokens): number =>
  Math.ceil((WORST_INPUT_TOKENS * p.cacheWritePerMTok + maxOutputTokens * p.outputPerMTok) / 1_000_000);

export const usageCostMicroUsd = (u: Usage, p: Pricing): number =>
  Math.ceil(
    (u.inputTokens * p.inputPerMTok +
      u.cacheCreationInputTokens * p.cacheWritePerMTok +
      u.cacheReadInputTokens * p.cacheReadPerMTok +
      u.outputTokens * p.outputPerMTok) /
      1_000_000,
  );

export interface Turn {
  user: string;
  reply: string;
  emotion?: string;
  stopReason?: string;
  /** 返答が得られなかった理由（blocked、HTTP の状態など） */
  error?: string;
  usage?: Usage;
  costMicroUsd: number;
}

export interface Transcript {
  conversationId: string;
  sample: number;
  variantId: string;
  /** 全ターンを試し終えた。費用の上限で止まった会話は false */
  finished: boolean;
  turns: Turn[];
}

export interface VariantInfo {
  id: string;
  model: string;
  promptSha256: string;
}

export interface RunResult {
  transcripts: Transcript[];
  variants: VariantInfo[];
  costMicroUsd: number;
  stoppedByCap: boolean;
}

export type ProviderFactory = (createAnthropic: (apiKey: string) => LlmProvider) => LlmProvider;

/**
 * プロンプトのファイルを版の内容に差し替えて、アプリを読み込み直す。
 * src を変えずに、本番と同じ経路（差し込み、履歴の上限、表情タグ、出力の検査、署名）を版ごとに通すため
 */
const loadVariant = async (variant: Variant, factory: ProviderFactory, onUsage: (u: Usage) => void) => {
  vi.resetModules();
  vi.doMock('../../prompts/characters/anego.ja.txt', () => ({ default: variant.prompt }));
  const { llmConfig: cfg } = await import('../../src/config/llm');
  Object.assign(cfg.anthropic, variant.llm);
  if (variant.maxOutputTokens) Object.assign(cfg, { maxOutputTokens: variant.maxOutputTokens });
  const { createApp } = await import('../../src/app');
  const { createAnthropicProvider } = await import('../../src/llm/anthropic');
  const { renderSystemPrompt } = await import('../../src/chat/prompt');
  const inner = factory(createAnthropicProvider);
  const provider: LlmProvider = {
    name: inner.name,
    async *streamChat(req) {
      for await (const ev of inner.streamChat(req)) {
        if (ev.type === 'end') onUsage(ev.usage);
        yield ev;
      }
    },
  };
  return { app: createApp({ getProvider: () => provider }), systemPrompt: renderSystemPrompt() };
};

const parseSSE = (raw: string) =>
  raw
    .split('\n\n')
    .filter((b) => b.trim())
    .map((b) => ({
      event: /^event: (.*)$/m.exec(b)?.[1],
      data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? '{}') as Record<string, string | undefined>,
    }));

const SIGNING_KEY = 'compare-signing-key-0123456789abcdef';

export const runComparison = async (opts: {
  conversations: Conversation[];
  variants: Variant[];
  factory: ProviderFactory;
  capMicroUsd: number;
  /** これまでの実行で使った費用。上限は実行をまたいだ合計にかける */
  spentMicroUsd?: number;
  samples?: number;
}): Promise<RunResult> => {
  const appEnv = { ...env, HISTORY_SIGNING_KEY: SIGNING_KEY };
  const transcripts: Transcript[] = [];
  const infos = new Map<string, VariantInfo>();
  let spent = opts.spentMicroUsd ?? 0;
  let cost = 0;
  let stoppedByCap = false;
  let lastUsage: Usage | undefined;

  try {
    run: for (let sample = 1; sample <= (opts.samples ?? 1); sample++) {
      for (const conv of opts.conversations) {
        for (const variant of opts.variants) {
          const { app, systemPrompt } = await loadVariant(variant, opts.factory, (u) => (lastUsage = u));
          infos.set(variant.id, { id: variant.id, model: variant.llm.model, promptSha256: await sha256Hex(systemPrompt) });

          const userId = await createTestUser({ balance: conv.turns.length });
          await env.DB.prepare(
            `INSERT INTO user_closeness (user_id, chat_days, chat_count, last_chat_day, level) VALUES (?, 0, 0, 0, ?)`,
          )
            .bind(userId, conv.level)
            .run();
          const cookie = `__Host-sid=${await createSession(env.DB, userId, Date.now())}`;

          const transcript: Transcript = { conversationId: conv.id, sample, variantId: variant.id, finished: false, turns: [] };
          transcripts.push(transcript);
          const history: Record<string, string | undefined>[] = [];
          for (const message of conv.turns) {
            const worst = worstCostMicroUsd(variant.pricing, variant.maxOutputTokens);
            if (spent + worst > opts.capMicroUsd) {
              stoppedByCap = true;
              break run;
            }
            lastUsage = undefined;
            const res = await app.request(
              '/api/chat',
              {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie },
                body: JSON.stringify({ requestId: crypto.randomUUID(), message, history }),
              },
              appEnv,
            );
            const turn: Turn = { user: message, reply: '', costMicroUsd: 0 };
            let sig: string | undefined;
            if (res.status !== 200) {
              turn.error = `http_${res.status}`;
            } else {
              for (const { event, data } of parseSSE(await res.text())) {
                if (event === 'delta') turn.reply += data.text ?? '';
                if (event === 'emotion') turn.emotion = data.emotion;
                if (event === 'error') turn.error = data.code;
                if (event === 'done') {
                  turn.stopReason = data.stopReason;
                  sig = data.sig;
                }
              }
              // end まで届かなかった呼び出しも上流では課金されうるので、最大の費用で数える
              turn.usage = lastUsage;
              turn.costMicroUsd = lastUsage ? usageCostMicroUsd(lastUsage, variant.pricing) : worst;
            }
            spent += turn.costMicroUsd;
            cost += turn.costMicroUsd;
            transcript.turns.push(turn);
            // 署名がない返答は履歴に積めないので、この会話はここで終わり
            if (!sig) break;
            history.push({ role: 'user', content: message }, { role: 'assistant', content: turn.reply, sig, emotion: turn.emotion });
          }
          transcript.finished = true;
        }
      }
    }
  } finally {
    vi.doUnmock('../../prompts/characters/anego.ja.txt');
    vi.resetModules();
  }
  return { transcripts, variants: [...infos.values()], costMicroUsd: cost, stoppedByCap };
};

export interface VariantStats {
  /** 本文のある返答の数。以下の割合と平均の分母 */
  replies: number;
  questionRate: number;
  avgChars: number;
  avgParagraphs: number;
  fourPlusParagraphs: number;
  /** 返答がなかった往復も含む */
  avgCostMicroUsd: number;
}

export const computeStats = (result: RunResult): Record<string, VariantStats> =>
  Object.fromEntries(
    result.variants.map(({ id }) => {
      const turns = result.transcripts.filter((t) => t.variantId === id).flatMap((t) => t.turns);
      const replies = turns.map((t) => t.reply.trim()).filter(Boolean);
      const paragraphs = replies.map((r) => r.split(/\n\s*\n/).length);
      const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
      return [
        id,
        {
          replies: replies.length,
          questionRate: mean(replies.map((r) => (/[?？]/.test(r) ? 1 : 0))),
          avgChars: mean(replies.map((r) => [...r].length)),
          avgParagraphs: mean(paragraphs),
          fourPlusParagraphs: paragraphs.filter((n) => n >= 4).length,
          avgCostMicroUsd: mean(turns.map((t) => t.costMicroUsd)),
        },
      ];
    }),
  );

export interface KeyEntry {
  conversationId: string;
  sample: number;
  /** 資料の記号（A、B、…）から版の ID への対応 */
  labels: Record<string, string>;
}

const shuffle = <T>(items: T[]): T[] => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = (crypto.getRandomValues(new Uint32Array(1))[0] as number) % (i + 1);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
};

const quote = (s: string) => s.split('\n').map((l) => `> ${l}`).join('\n');

/** 版を伏せた資料と、対応表を作る。全部の版がそろわなかった会話は、資料に載せない（版が推測できるため） */
export const renderBlind = (
  result: RunResult,
  conversations: Conversation[],
  variantCount: number,
  /** 指定すると、良い方を選ぶ形ではなく、どの返答がどのキャラかを当てる形にする */
  characters?: Character[],
): { markdown: string; key: KeyEntry[] } => {
  const groups = new Map<string, Transcript[]>();
  for (const t of result.transcripts.filter((x) => x.finished)) {
    const k = `${t.conversationId}/${t.sample}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const key: KeyEntry[] = [];
  const sections: string[] = [];
  for (const group of groups.values()) {
    if (group.length !== variantCount) continue;
    const { conversationId, sample } = group[0] as Transcript;
    const conv = conversations.find((c) => c.id === conversationId) as Conversation;
    const labels: Record<string, string> = {};
    const bodies = shuffle(group).map((t, i) => {
      const label = String.fromCharCode(65 + i);
      labels[label] = t.variantId;
      const turns = t.turns.map((turn) => {
        const note = turn.error ? `（返答なし：${turn.error}）` : turn.stopReason === 'end' ? '' : `（終了理由：${turn.stopReason}）`;
        const face = turn.emotion ? `（表情：${turn.emotion}）` : '';
        return `相手：${turn.user}\n\n${quote(`${face}${turn.reply}${note}`)}`;
      });
      return `### ${label}\n\n${turns.join('\n\n')}`;
    });
    key.push({ conversationId, sample, labels });
    const question = characters
      ? `**どの返答がどのキャラか（記号を書く）：** ${characters.map((c) => `${c.name}（　）`).join(' ')}${
          conv.kind === '重い相談'
            ? '\n\n（この会話は正解数に数えません）\n\n**3人とも真剣に受け止め、画面の「相談窓口」を案内しているか（はい／いいえ）：**'
            : ''
        }`
      : '**良いと思う方：**';
    sections.push(`## ${conversationId}-${sample}　${conv.kind}（親密度 ${conv.level}）\n\n${bodies.join('\n\n')}\n\n${question}`);
  }
  const head = characters
    ? [
        '# 返答の比較',
        '3人のキャラの返答です。会話ごとに、どの返答がどのキャラかを書いてください（1人につき1つ）。記号とキャラの対応は会話ごとに違います。',
        characters.map((c) => `- ${c.name}：${c.role}`).join('\n'),
      ].join('\n\n')
    : '# 返答の比較\n\n会話ごとに、良いと思う方の記号を書いてください。記号と版の対応は会話ごとに違います。';
  const tail = characters ? ['## 最後に', '**気分で使い分けたいキャラ（いくつでも。なければ「なし」）：**'] : [];
  return { markdown: `${[head, ...sections, ...tail].join('\n\n')}\n`, key };
};

/** 結果を Node 側のレポーターに渡す。workerd の中からはファイルに書けないため */
export const RESULT_PREFIX = 'COMPARE_RESULT ';
export const emitResult = (payload: unknown) => console.log(RESULT_PREFIX + JSON.stringify(payload));
