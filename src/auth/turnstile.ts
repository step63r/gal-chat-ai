const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5_000;
export const MAX_TURNSTILE_TOKEN_LENGTH = 2048;
export const TURNSTILE_ACTION = 'login';

/**
 * Cloudflare が公開しているテスト用の秘密鍵（必ず成功 / 必ず失敗 / 使用済み扱い）。
 * これらは hostname が常に example.com で、action を返さないので、照合を緩める。
 */
const TEST_SECRET_KEYS = new Set(
  ['1x', '2x', '3x'].map((p) => `${p}0000000000000000000000000000000AA`),
);
const TEST_HOSTNAME = 'example.com';

export interface TurnstileInput {
  secret: string;
  token: string;
  /** 照合する自サイトのホスト名（APP_ORIGIN から取る） */
  expectedHostname: string;
  remoteIp: string | null;
}

export type TurnstileVerifier = (input: TurnstileInput) => Promise<boolean>;

interface SiteverifyResponse {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  'error-codes'?: unknown;
}

/**
 * siteverify でトークンを検証する。通信の失敗・タイムアウト・想定外の応答は、すべて「失敗」として扱う。
 * Cloudflare 側の障害中に素通しすると、その間に偽アカウントを量産されて無償配布が流出するため。
 */
export const createTurnstileVerifier =
  (fetchFn: typeof fetch = (...args) => fetch(...args)): TurnstileVerifier =>
  async ({ secret, token, expectedHostname, remoteIp }) => {
    const form = new URLSearchParams({ secret, response: token, idempotency_key: crypto.randomUUID() });
    if (remoteIp) form.set('remoteip', remoteIp);

    let data: SiteverifyResponse;
    try {
      const res = await fetchFn(SITEVERIFY_URL, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      data = (await res.json()) as SiteverifyResponse;
    } catch {
      console.error(JSON.stringify({ event: 'turnstile_unavailable' }));
      return false;
    }

    const isTestKey = TEST_SECRET_KEYS.has(secret);
    const hostnameOk =
      data.hostname === expectedHostname || (isTestKey && data.hostname === TEST_HOSTNAME);
    // 他のページ用に発行されたトークンを流用させないため、action も照合する
    const actionOk = data.action === TURNSTILE_ACTION || (isTestKey && data.action === undefined);
    const ok = data.success === true && hostnameOk && actionOk;
    if (!ok) {
      const codes = Array.isArray(data['error-codes']) ? data['error-codes'].filter((c) => typeof c === 'string') : [];
      console.warn(
        JSON.stringify({ event: 'turnstile_rejected', errorCodes: codes, hostnameOk, actionOk }),
      );
    }
    return ok;
  };

export const verifyTurnstile: TurnstileVerifier = createTurnstileVerifier();
