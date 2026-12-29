import type { FunnelClientStep } from '../../src/config/funnel';
import { readAttribution } from './attribution';
import { postJson } from './dom';

// 保存が禁止されたブラウザでも、同じページでは1回にする
const sent = new Set<FunnelClientStep>();

/** 同じタブでは step ごとに1回だけ送る。失敗しても画面には何も出さない */
export const sendFunnel = (step: FunnelClientStep) => {
  if (sent.has(step)) return;
  sent.add(step);
  const key = `funnel:${step}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {
    // 覚えられなくても送る
  }
  void postJson('/api/funnel', { step, source: readAttribution().source }).catch(() => {});
};
