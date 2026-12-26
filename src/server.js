import http from 'node:http';
import { sendJson } from './http.js';
import { logger } from './logger.js';
import { routes } from './routes/index.js';

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    // prefix:true معناها إن الراوت بيخدم كل ما تحته (زي /web/media/<id>).
    const route = routes.find((r) => r.method === req.method
      && (r.prefix ? (url.pathname === r.path || url.pathname.startsWith(`${r.path}/`)) : r.path === url.pathname));
    if (!route) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }
    try {
      await route.handler(req, res, url);
    } catch (err) {
      logger.error('request failed', err, { source: 'server', path: url.pathname });
      if (!res.headersSent) sendJson(res, 500, { ok: false });
    }
  });
}
