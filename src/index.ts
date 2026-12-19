import { Hono } from 'hono';

const app = new Hono<{ Bindings: Env }>();

app.get('/api/health', (c) => c.json({ status: 'ok' }));

// 未定義の API はアセット側にフォールバックさせず、JSON の 404 を返す。
app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

export default app;
