import Stripe from 'stripe';
import type { CreditPack } from '../config/billing';

/**
 * Stripe との通信を1つのモジュールに集める。テストでは StripeGateway をモックに差し替え、ネットワークに出ない。
 * Webhook の署名検証だけは、テストでも SDK の本物を使う（検証そのものを確かめるため）。
 */

export interface StripeEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** "live" のときだけ本番の決済。それ以外（未設定・打ち間違いを含む）はテストモード */
  STRIPE_MODE?: string;
}

export type StripeMode = 'test' | 'live';

export const stripeMode = (env: StripeEnv): StripeMode => (env.STRIPE_MODE === 'live' ? 'live' : 'test');

/** 付与の判断に使うセッションの情報。Stripe のオブジェクトから必要な値だけを取り出したもの */
export interface CheckoutSessionInfo {
  id: string;
  url: string | null;
  paymentStatus: string | null;
  clientReferenceId: string | null;
  amountTotal: number | null;
  currency: string | null;
  paymentIntent: string | null;
  /** 作成時に metadata に入れた自分の requestId */
  requestId?: string;
}

export interface CreateCheckoutParams {
  requestId: string;
  userId: string;
  email: string;
  pack: CreditPack & { id: string };
  successUrl: string;
  cancelUrl: string;
  /** UNIX 秒 */
  expiresAt: number;
}

export interface StripeGateway {
  createCheckoutSession(p: CreateCheckoutParams): Promise<CheckoutSessionInfo>;
  retrieveCheckoutSession(id: string): Promise<CheckoutSessionInfo>;
}

/**
 * 設定したモードのキーだけを受け付ける。モードをキーの接頭辞から推定しないのは、
 * 本番キー（sk_live_ / rk_live_）を誤って設定しただけで課金が始まらないようにするため。
 */
export const isSecretKeyFor = (key: string | undefined, mode: StripeMode): key is string =>
  !!key && new RegExp(`^(sk|rk)_${mode}_\\w+$`).test(key);

export const isTestSecretKey = (key: string | undefined): key is string => isSecretKeyFor(key, 'test');

export const isWebhookSecret = (secret: string | undefined): secret is string =>
  !!secret && /^whsec_\w+$/.test(secret);

// SDK の既定のバージョンに固定する。SDK を更新したときに、Stripe の応答の形が黙って変わらないようにするため
const API_VERSION = '2026-12-16.endive' as const;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const idOf = (v: unknown): string | null =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? str((v as { id: unknown }).id) : null;

/** Stripe の Checkout セッション（API の応答、または Webhook の data.object）から必要な値を取り出す */
export const toSessionInfo = (obj: unknown): CheckoutSessionInfo | null => {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  const id = str(o.id);
  if (!id) return null;
  const metadata = o.metadata && typeof o.metadata === 'object' ? (o.metadata as Record<string, unknown>) : {};
  return {
    id,
    url: str(o.url),
    paymentStatus: str(o.payment_status),
    clientReferenceId: str(o.client_reference_id),
    amountTotal: typeof o.amount_total === 'number' ? o.amount_total : null,
    currency: str(o.currency),
    paymentIntent: idOf(o.payment_intent),
    requestId: str(metadata.requestId) ?? undefined,
  };
};

export const createStripeGateway = (secretKey: string): StripeGateway => {
  const stripe = new Stripe(secretKey, {
    apiVersion: API_VERSION,
    // Workers 用のビルドは既定でも fetch を使うが、実行環境の判定に頼らないよう明示する
    httpClient: Stripe.createFetchHttpClient(),
  });
  return {
    async createCheckoutSession(p) {
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          line_items: [
            {
              price_data: { currency: p.pack.currency, unit_amount: p.pack.amount, product_data: { name: p.pack.name } },
              quantity: 1,
            },
          ],
          client_reference_id: p.userId,
          metadata: { requestId: p.requestId, userId: p.userId, packId: p.pack.id },
          customer_email: p.email,
          allowed_payment_method_types: ['card'],
          // Managed Payments（Stripe が販売者になる仕組み）は、アカウントによっては既定で有効で、
          // 有効だと allowed_payment_method_types を使えない。販売者を誰にするかは税・特商法の表記に関わる
          // 判断なので（M9 で確認）、それまでは承認済みの設計どおり、自分が販売者でカードだけの形にする
          managed_payments: { enabled: false },
          expires_at: p.expiresAt,
          success_url: p.successUrl,
          cancel_url: p.cancelUrl,
        },
        // 二度押しや再送でセッションが二重にできないようにする（同じキーなら Stripe は同じ応答を返す）
        { idempotencyKey: p.requestId },
      );
      const info = toSessionInfo(session);
      if (!info) throw new Error('unexpected checkout session response');
      return info;
    },
    async retrieveCheckoutSession(id) {
      const info = toSessionInfo(await stripe.checkout.sessions.retrieve(id));
      if (!info) throw new Error('unexpected checkout session response');
      return info;
    },
  };
};

/** キーが不正（未設定・モードと違う）なら null。呼び出し側で 503 にする */
export const gatewayFromEnv = (env: StripeEnv): StripeGateway | null =>
  isSecretKeyFor(env.STRIPE_SECRET_KEY, stripeMode(env)) ? createStripeGateway(env.STRIPE_SECRET_KEY) : null;

export interface VerifiedEvent {
  id: string;
  type: string;
  livemode: boolean;
  object: unknown;
}

const cryptoProvider = Stripe.createSubtleCryptoProvider();

/**
 * Webhook の署名を検証する。失敗したら null。
 * 許容時間はライブラリの既定（5分）を使う（0 にすると古いイベントの再送を受けられないため、変えない）。
 */
export const verifyWebhook = async (rawBody: string, header: string, secret: string): Promise<VerifiedEvent | null> => {
  try {
    const event = await Stripe.webhooks.constructEventAsync(rawBody, header, secret, undefined, cryptoProvider);
    return { id: event.id, type: event.type, livemode: event.livemode, object: event.data.object };
  } catch {
    return null;
  }
};
