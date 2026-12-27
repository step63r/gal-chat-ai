// 流入元の記録（docs/design/m17-attribution.md）。サーバと画面の両方から読むので、Workers の API は使わない

/** utm_source として受け付ける値。URL に紛れた個人情報や表記の揺れを保存しないよう、一覧にないものは other にまとめる */
export const ATTRIBUTION_SOURCES = ['x', 'google_ads', 'zenn', 'qiita', 'pixiv', 'tiktok', 'youtube'] as const;

export type AttributionSource = (typeof ATTRIBUTION_SOURCES)[number] | 'other';

export interface Attribution {
  /** null は、直接の訪問か不明 */
  source: AttributionSource | null;
  campaign: string | null;
}

export const NO_ATTRIBUTION: Attribution = { source: null, campaign: null };

const CAMPAIGN_FORMAT = /^[a-z0-9_-]{1,32}$/;

/** 外から来た値を検証する。集計のための値なので、不正でもエラーにせず、使える部分だけを残す */
export const parseAttribution = (value: unknown): Attribution => {
  if (typeof value !== 'object' || value === null) return NO_ATTRIBUTION;
  const { source, campaign } = value as Record<string, unknown>;
  if (typeof source !== 'string' || source === '') return NO_ATTRIBUTION;
  const lowerSource = source.toLowerCase();
  const lowerCampaign = typeof campaign === 'string' ? campaign.toLowerCase() : '';
  return {
    source: ATTRIBUTION_SOURCES.find((s) => s === lowerSource) ?? 'other',
    campaign: CAMPAIGN_FORMAT.test(lowerCampaign) ? lowerCampaign : null,
  };
};
