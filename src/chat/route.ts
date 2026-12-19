import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { llmConfig } from '../config/llm';
import { createCanaryGuard } from '../llm/canary';
import { LlmError, type LlmEnv, type LlmProvider, type StopReason, type Usage } from '../llm';
import { buildMessages, canonicalize, parseChatInput } from './input';
import { renderSystemPrompt, systemPromptCanary } from './prompt';
import { isUsableSigningKey, signTurn, verifyTurn } from './signature';

export type ChatEnv = LlmEnv & {
  /** "true" のときだけ認証なしのチャットを許可する。認証（マイルストーン4）ができるまでのローカル開発用 */
  DEV_UNAUTHENTICATED_CHAT?: string;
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

export const createChatRoute = (deps: ChatRouteDeps) => {
  const route = new Hono<{ Bindings: ChatEnv }>();

  route.post('/', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    // 認証ができるまでは明示的に有効化したときだけ使える。誤って公開されても API を叩かれないようにするため
    if (c.env.DEV_UNAUTHENTICATED_CHAT !== 'true') return c.json({ error: 'not_found' }, 404);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_body' }, 400);
    }
    const input = parseChatInput(body);
    if (!input.ok) return c.json({ error: input.error }, 400);

    const signingKey = c.env.HISTORY_SIGNING_KEY;
    const provider = deps.getProvider(c.env);
    if (!provider || !isUsableSigningKey(signingKey)) {
      console.error(JSON.stringify({ event: 'chat_config_error', provider: !!provider, signingKey: false }));
      return c.json({ error: 'unavailable' }, 503);
    }

    for (const [i, sig] of input.signatures.entries()) {
      const user = input.history[i * 2];
      const assistant = input.history[i * 2 + 1];
      if (!user || !assistant || !(await verifyTurn(signingKey, user.content, assistant.content, sig))) {
        return c.json({ error: 'invalid_history_signature' }, 400);
      }
    }

    const messages = buildMessages(input.history, input.message);
    const system = renderSystemPrompt();
    const startedAt = Date.now();
    const upstream = new AbortController();

    return streamSSE(c, async (stream) => {
      stream.onAbort(() => upstream.abort());
      const guard = createCanaryGuard(systemPromptCanary);
      let status: 'ok' | 'blocked' | 'error' | 'client_aborted' = 'ok';
      let stopReason: StopReason | undefined;
      let usage: Usage | undefined;
      let errorKind: string | undefined;
      // クライアントに実際に流した文字列。署名はこれに対して付ける
      let emitted = '';

      try {
        for await (const ev of provider.streamChat({
          system,
          messages,
          maxOutputTokens: llmConfig.maxOutputTokens,
          signal: upstream.signal,
        })) {
          if (ev.type === 'text') {
            const { emit, leaked } = guard.push(ev.text);
            if (leaked) {
              status = 'blocked';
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
        if (status === 'ok') {
          const rest = guard.flush();
          if (rest) {
            emitted += rest;
            await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: rest }) });
          }
          // 次のリクエストで、この返答を履歴として送るときに sig として付けてもらう。
          // 本文が空（refusal で何も出なかった等）なら、履歴に残せないので署名しない
          const sig = canonicalize(emitted) ? await signTurn(signingKey, input.message, emitted) : undefined;
          await stream.writeSSE({ event: 'done', data: JSON.stringify({ stopReason: stopReason ?? 'other', sig }) });
        }
      } catch (err) {
        if (stream.aborted) {
          status = 'client_aborted';
        } else {
          status = 'error';
          errorKind = err instanceof LlmError ? err.kind : 'unknown';
          await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: clientErrorCode(err) }) });
        }
      } finally {
        // 会話の本文はログに残さない（5.4章）
        console.log(
          JSON.stringify({
            event: 'chat',
            provider: provider.name,
            status,
            stopReason,
            errorKind,
            usage,
            durationMs: Date.now() - startedAt,
          }),
        );
      }
    });
  });

  return route;
};
