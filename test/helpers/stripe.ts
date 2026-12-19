import { env } from 'cloudflare:workers';
import type { createApp } from '../../src/app';

export const WEBHOOK_SECRET = 'whsec_testsecret0123456789';
export const stripeEnv = { ...env, STRIPE_SECRET_KEY: 'sk_test_dummy0123456789', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Stripe の公式の方式（docs.stripe.com/webhooks）で Stripe-Signature ヘッダを作る：
 * 署名の対象は「タイムスタンプ + "." + 生の本文」、方式は HMAC-SHA256。SDK の関数は使わず、仕様から独立に作る
 */
export const signPayload = async (payload: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)) => {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`));
  return `t=${timestamp},v1=${hex(sig)}`;
};

export const makeEvent = (type: string, object: Record<string, unknown>, opts: { id?: string; livemode?: boolean } = {}) => ({
  id: opts.id ?? `evt_test_${crypto.randomUUID()}`,
  object: 'event',
  type,
  livemode: opts.livemode ?? false,
  created: Math.floor(Date.now() / 1000),
  data: { object },
});

type App = ReturnType<typeof createApp>;

export const postWebhook = async (
  app: App,
  event: unknown,
  opts: { signature?: string | null; body?: string; headers?: Record<string, string>; e?: object } = {},
) => {
  const payload = JSON.stringify(event);
  const signature = opts.signature === undefined ? await signPayload(payload) : opts.signature;
  return app.request(
    '/api/stripe/webhook',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        ...(signature === null ? {} : { 'stripe-signature': signature }),
        ...opts.headers,
      },
      body: opts.body ?? payload,
    },
    opts.e ?? stripeEnv,
  );
};
