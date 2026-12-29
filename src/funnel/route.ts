import { Hono } from 'hono';
import { isFunnelClientStep } from '../config/funnel';
import { recordFunnel } from './record';

/** 画面で起きた step を数える。登録の前の人が対象なので、ログインは求めない */
export const createFunnelRoute = () => {
  const route = new Hono<{ Bindings: { DB: D1Database } }>();

  route.post('/', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const { step, source } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    if (!isFunnelClientStep(step)) return c.json({ error: 'invalid_step' }, 400);
    await recordFunnel(c.env.DB, step, source, Date.now());
    return c.body(null, 204);
  });

  return route;
};
