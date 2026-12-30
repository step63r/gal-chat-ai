import { Hono } from 'hono';
import { type AuthVariables, requireAdmin } from '../auth/session';
import { adminConfig } from '../config/admin';
import { loadSummary, loadUsers } from './queries';

export type AdminEnv = { DB: D1Database };

/** 管理画面の API（docs/design/m20-admin.md）。見るだけで、書き込む API は作らない */
export const createAdminRoute = () => {
  const route = new Hono<{ Bindings: AdminEnv; Variables: AuthVariables }>();

  route.use('*', requireAdmin);
  route.use('*', async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });

  route.get('/summary', async (c) => {
    const raw = c.req.query('days') ?? String(adminConfig.defaultDays);
    const days = adminConfig.dayOptions.find((d) => String(d) === raw);
    if (days === undefined) return c.json({ error: 'invalid_days' }, 400);
    return c.json(await loadSummary(c.env.DB, days, Date.now()));
  });

  route.get('/users', async (c) => {
    const raw = c.req.query('offset') ?? '0';
    if (!/^\d{1,9}$/.test(raw)) return c.json({ error: 'invalid_offset' }, 400);
    return c.json(await loadUsers(c.env.DB, Number(raw)));
  });

  return route;
};
