// どこで離れたかの記録（docs/design/m19-demo.md）。サーバと画面の両方から読むので、Workers の API は使わない

/** POST /api/funnel で受け付ける step */
export const FUNNEL_CLIENT_STEPS = ['lp_view', 'demo_start', 'demo_finish', 'demo_voice', 'login_view'] as const;

export type FunnelClientStep = (typeof FUNNEL_CLIENT_STEPS)[number];

/** サーバが自分で数える step。外からは受け付けない */
export type FunnelStep = FunnelClientStep | 'link_requested' | 'link_opened';

export const isFunnelClientStep = (v: unknown): v is FunnelClientStep =>
  (FUNNEL_CLIENT_STEPS as readonly unknown[]).includes(v);
