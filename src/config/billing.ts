export interface CreditPack {
  /** 決済画面に表示する商品名 */
  name: string;
  credits: number;
  /** 税込みの金額。JPY は小数点以下のない通貨なので、円の整数をそのまま渡す */
  amount: number;
  currency: 'jpy';
}

export const billingConfig = {
  // 価格は仮の値（docs/design/m5-stripe.md 3章）。改定はここだけを変える
  packs: {
    pack_200: { name: 'クレジット 200', credits: 200, amount: 500, currency: 'jpy' },
  } satisfies Record<string, CreditPack>,
  // 放置されたセッションを早く片付ける。Stripe が受け付けるのは作成から30分〜24時間なので、
  // ちょうど30分だと、Stripe に届くまでの時間の分だけ下限を割って拒否されうる。余裕を持たせて35分にする
  checkoutExpiryMs: 35 * 60 * 1000,
  // 同じユーザによるセッション作成の連打を止める（IP 単位の制限は M6）
  checkoutLimit: { max: 5, windowMs: 10 * 60 * 1000 },
} as const;

export type PackId = keyof typeof billingConfig.packs;

export const findPack = (id: unknown): (CreditPack & { id: PackId }) | null =>
  typeof id === 'string' && Object.hasOwn(billingConfig.packs, id)
    ? { id: id as PackId, ...billingConfig.packs[id as PackId] }
    : null;
