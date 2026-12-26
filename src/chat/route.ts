import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { type AuthVariables, requireUser } from '../auth/session';
import { chatPauseReason, estimateCostMicroUsd, recordUsage } from '../budget/usage';
import { getClosenessLevel } from '../closeness/level';
import { DEFAULT_CHARACTER } from '../config/characters';
import { emergencyConfig } from '../config/emergency';
import type { Emotion } from '../config/expressions';
import { llmConfig } from '../config/llm';
import { completeChat, refundChat, reserveChat } from '../credits/ledger';
import { createEmotionTagParser, splitTrailingTag } from '../llm/emotion-tag';
import { type LeakReason, createOutputGuard } from '../llm/output-guard';
import { LlmError, type LlmEnv, type LlmProvider, type StopReason, type Usage } from '../llm';
import { buildMessages, canonicalize, parseChatInput } from './input';
import { isValidUserName, renderSystemPrompt, systemPromptCanary } from './prompt';
import { isUsableSigningKey, signTurn, verifyTurn } from './signature';

export type ChatEnv = LlmEnv & {
  DB: D1Database;
  /** 履歴の assistant 発言に付ける HMAC 署名の鍵（シークレット、32文字以上） */
  HISTORY_SIGNING_KEY?: string;
};

export interface ChatRouteDeps {
  getProvider: (env: ChatEnv) => LlmProvider | null;
}

// クライアントに返すエラーコード。内部の詳細（上流のステータスやメッセージ）は出さない
type ClientErrorCode = 'blocked' | 'busy' | 'timeout' | 'unavailable';

const clientErrorCode = (err: unknown): ClientErrorCode => {
  if (err instanceof LlmError) {
    if (err.kind === 'rate_limited' || err.kind === 'overloaded') return 'busy';
    if (err.kind === 'timeout') return 'timeout';
  }
  return 'unavailable';
};

type Outcome = 'ok' | 'blocked' | 'error' | 'client_aborted';

/**
 * 返却するかどうか（決定済みの方針）。
 * - refusal と上流のエラー：返却（ユーザは答えを受け取っていない）
 * - カナリアで差し止め：消費（攻撃のコストを攻撃者に負わせる）
 * - クライアントの切断：消費（それまでの出力トークンは課金済み）
 */
const shouldRefund = (outcome: Outcome, stopReason: StopReason | undefined): boolean =>
  outcome === 'error' || (outcome === 'ok' && stopReason === 'refusal');

const reserveErrorStatus = { insufficient: 402, busy: 409, duplicate: 409, rate_limited: 429, daily_limit: 429 } as const;

export const createChatRoute = (deps: ChatRouteDeps) => {
  const route = new Hono<{ Bindings: ChatEnv; Variables: AuthVariables }>();

  route.post(
    '/',
    requireUser,
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const user = c.var.user as NonNullable<typeof c.var.user>;

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'invalid_body' }, 400);
      }
      const input = parseChatInput(body);
      if (!input.ok) return c.json({ error: input.error }, 400);
      const character = input.character ?? DEFAULT_CHARACTER;

      const signingKey = c.env.HISTORY_SIGNING_KEY;
      const provider = deps.getProvider(c.env);
      if (!provider || !isUsableSigningKey(signingKey)) {
        console.error(JSON.stringify({ event: 'chat_config_error', provider: !!provider, signingKey: false }));
        return c.json({ error: 'unavailable' }, 503);
      }

      for (const [i, sig] of input.signatures.entries()) {
        const u = input.history[i * 2];
        const a = input.history[i * 2 + 1];
        if (!u || !a || !(await verifyTurn(signingKey, user.id, character, u.content, a.content, sig))) {
          return c.json({ error: 'invalid_history_signature' }, 400);
        }
      }

      // 日次予算と手動の停止スイッチは、管理者にも適用する（CLAUDE.md 5.2）。止めるときは予約もしない
      const paused = await chatPauseReason(c.env.DB, Date.now());
      if (paused) {
        console.warn(JSON.stringify({ event: 'chat_paused', reason: paused, userId: user.id }));
        return c.json({ error: 'service_paused' }, 503);
      }

      // レベルは DB の記録だけで決め、リクエストの内容は使わない。今回の往復を数える前の値を使う。
      // 予約の前に読むのは、読み出しに失敗したときに予約を残さないため
      const closenessLevel = await getClosenessLevel(c.env.DB, user.id);

      // 管理者かどうかは、セッションから引いた DB の role だけで決める
      const reservation = await reserveChat(c.env.DB, {
        requestId: input.requestId,
        userId: user.id,
        isAdmin: user.role === 'admin',
        now: Date.now(),
      });
      if (!reservation.ok) {
        return c.json({ error: reservation.reason }, reserveErrorStatus[reservation.reason]);
      }

      const messages = buildMessages(input.history, input.message);
      // 直前も固定文だったら別の文にする。履歴は署名を検証し、canonicalize 済み
      const previous = input.history.at(-1)?.content;
      const repeated = [emergencyConfig.first, emergencyConfig.followUp].some((t) => canonicalize(t) === previous);
      const emergencyReply = repeated ? emergencyConfig.followUp : emergencyConfig.first;
      // 呼び名は保存するときに検証済みだが、DB の値が不正でも会話は止めず、既定の呼び名で続ける
      let userName: string | undefined;
      if (user.userName !== null) {
        if (isValidUserName(user.userName)) userName = user.userName;
        else console.error(JSON.stringify({ event: 'invalid_stored_user_name', userId: user.id }));
      }
      const system = renderSystemPrompt(userName, closenessLevel, character);
      const startedAt = Date.now();
      const upstream = new AbortController();
      const db = c.env.DB;

      return streamSSE(c, async (stream) => {
        stream.onAbort(() => upstream.abort());
        const guard = createOutputGuard({ systemPrompt: system, canary: systemPromptCanary });
        const tagParser = createEmotionTagParser();
        let emotion: Emotion | undefined;
        let outcome: Outcome = 'ok';
        let blockReason: LeakReason | undefined;
        let stopReason: StopReason | undefined;
        let usage: Usage | undefined;
        let errorKind: string | undefined;
        let emergency = false;
        // クライアントに実際に流した文字列。署名はこれに対して付ける
        let emitted = '';

        try {
          try {
            for await (const ev of provider.streamChat({
              system,
              messages,
              maxOutputTokens: llmConfig.maxOutputTokens,
              signal: upstream.signal,
            })) {
              if (ev.type === 'text') {
                // 固定文を送ったあとの文章は捨てる。使用量を取るために、読み取りは最後まで続ける
                if (emergency) continue;
                const tag = tagParser.push(ev.text);
                if (tag.emergency) {
                  emergency = true;
                  emotion = 'worried';
                  await stream.writeSSE({ event: 'emotion', data: JSON.stringify({ emotion }) });
                  emitted = emergencyReply;
                  await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: emitted }) });
                  continue;
                }
                if (tag.emotion) {
                  emotion = tag.emotion;
                  // 本文より先に送り、返答が出始めるときに表情が変わるようにする
                  await stream.writeSSE({ event: 'emotion', data: JSON.stringify({ emotion }) });
                }
                const { emit, leaked } = guard.push(tag.text);
                if (leaked) {
                  outcome = 'blocked';
                  blockReason = leaked;
                  upstream.abort();
                  // クライアントはこのイベントを受けたら、表示中の途中の返答を破棄する
                  await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: 'blocked' }) });
                  break;
                }
                if (emit) {
                  emitted += emit;
                  await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: emit }) });
                }
              } else {
                stopReason = ev.stopReason;
                usage = ev.usage;
              }
            }
          } catch (err) {
            // 固定文はもう届けている。エラーにすると画面が返答ごと消すので、正常に終わらせる
            if (!emergency || stream.aborted) throw err;
            errorKind = err instanceof LlmError ? err.kind : 'unknown';
          }
          // 拒否や長さの上限でも、固定文は届いているので返却しない
          if (emergency && !stream.aborted) stopReason = 'end';
          if (outcome === 'ok') {
            // タグかどうか決まらずに残った分も、出力の検査を通してから流す
            const last = guard.push(tagParser.flush());
            if (last.leaked) {
              outcome = 'blocked';
              blockReason = last.leaked;
              await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: 'blocked' }) });
            } else if (last.emit) {
              emitted += last.emit;
              await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: last.emit }) });
            }
          }
          if (outcome === 'ok') {
            const trailing = splitTrailingTag(guard.flush());
            // 先頭にタグがなかったときだけ、末尾のタグを表情に使う
            if (trailing.emotion && !emotion) {
              emotion = trailing.emotion;
              await stream.writeSSE({ event: 'emotion', data: JSON.stringify({ emotion }) });
            }
            const rest = trailing.text;
            if (rest) {
              emitted += rest;
              await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: rest }) });
            }
            // 次のリクエストで、この返答を履歴として送るときに sig として付けてもらう。
            // 本文が空（refusal で何も出なかった等）なら、履歴に残せないので署名しない
            const sig = canonicalize(emitted)
              ? await signTurn(signingKey, user.id, character, input.message, emitted)
              : undefined;
            await stream.writeSSE({ event: 'done', data: JSON.stringify({ stopReason: stopReason ?? 'other', sig }) });
          }
        } catch (err) {
          if (stream.aborted) {
            outcome = 'client_aborted';
          } else {
            outcome = 'error';
            errorKind = err instanceof LlmError ? err.kind : 'unknown';
            await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: clientErrorCode(err) }) });
          }
        } finally {
          const refund = shouldRefund(outcome, stopReason);
          const countsTowardCloseness =
            outcome === 'ok' && stopReason !== undefined && stopReason !== 'refusal' && !stream.aborted;
          const settle = (async () => {
            const params = {
              requestId: input.requestId,
              stopReason: stopReason ?? outcome,
              inputTokens: usage?.inputTokens,
              outputTokens: usage?.outputTokens,
              now: Date.now(),
              countsTowardCloseness,
            };
            try {
              await (refund ? refundChat(db, params) : completeChat(db, params));
            } catch {
              // 確定に失敗しても、予約はリースの期限切れで返却として回収される（ユーザに不利にならない側に倒れる）
              console.error(JSON.stringify({ event: 'chat_settle_failed', requestId: input.requestId }));
            }
          })();
          // 費用は返却したかどうかに関係なく、Anthropic に払った分として積む（予算は実際の支出を抑えるためのもの）
          const cost = estimateCostMicroUsd(usage);
          const record = (async () => {
            try {
              if (await recordUsage(db, Date.now(), cost)) {
                console.warn(JSON.stringify({ event: 'budget_exceeded' }));
              }
            } catch {
              // 記録に失敗しても会話の結果には影響させない
              console.error(JSON.stringify({ event: 'usage_record_failed', requestId: input.requestId }));
            }
          })();
          const pending = Promise.all([settle, record]);
          // クライアントが切断しても確定まで走らせる。テスト（app.request）では executionCtx がないので待つだけにする
          try {
            c.executionCtx.waitUntil(pending);
          } catch {}
          await pending;

          // 会話の本文はログに残さない（5.4章）
          console.log(
            JSON.stringify({
              event: 'chat',
              userId: user.id,
              requestId: input.requestId,
              provider: provider.name,
              character,
              status: outcome,
              stopReason,
              blockReason,
              emotion: emotion ?? null,
              closenessLevel,
              errorKind,
              emergency,
              refunded: refund,
              usage,
              costMicroUsd: cost,
              durationMs: Date.now() - startedAt,
            }),
          );
        }
      });
    },
  );

  return route;
};
