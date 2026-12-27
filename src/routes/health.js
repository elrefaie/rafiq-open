import { config } from '../config.js';
import { healthSnapshot } from '../db.js';
import { sendJson } from '../http.js';
import { configuredProviders } from '../video/index.js';
import { activeProviders } from '../llm/index.js';
import { vectorAvailable } from '../memory.js';
import { readSession } from '../web/auth.js';

// Root: a request with a session goes to the app, and a visitor gets a small health reply
// (so the Render health check does not fail on a redirect).
async function root(req, res) {
  const cookie = String(req.headers.cookie || '');
  const token = cookie.split(';').map((p) => p.trim()).find((p) => p.startsWith('rafiq_session='));
  const raw = token ? decodeURIComponent(token.split('=').slice(1).join('=')) : '';
  if (raw) {
    const session = await readSession(raw).catch(() => null);
    if (session) {
      res.writeHead(303, { location: '/web/chat' });
      res.end();
      return;
    }
  }
  sendJson(res, 200, { ok: true, service: 'rafiq' });
}

// Public health: as little information as possible. Anyone can confirm the service is up, and
// nobody sees providers, numbers or settings.
async function health(req, res) {
  try {
    const snapshot = await healthSnapshot();
    sendJson(res, 200, {
      ok: true,
      service: 'rafiq',
      uptime_seconds: Math.round(process.uptime()),
      db_ok: Boolean(snapshot.db_ok),
    });
  } catch (err) {
    sendJson(res, 503, { ok: false, error: String(err) });
  }
}

// Details are for the owner only, and require the admin token. Anyone else gets a 404.
async function details(req, res) {
  if (!config.adminToken || (req.headers.authorization || '') !== `Bearer ${config.adminToken}`) {
    return sendJson(res, 404, { ok: false });
  }
  try {
    const snapshot = await healthSnapshot();
    sendJson(res, 200, {
      ok: true,
      service: 'rafiq',
      model: config.llm.provider,
      // Every provider whose key is configured, so it is clear who routing can see.
      models: activeProviders(),
      // The video providers whose key is configured. It stays empty if there is none.
      video: configuredProviders(),
      // The search engine whose key is configured, and null if there is none.
      search: config.search.tavilyKey ? 'tavily' : null,
      timezone: config.timezone,
      // Semantic memory is on if the memory_chunks table exists.
      memory: (await vectorAvailable()) ? 'pgvector' : 'off',
      uptime_seconds: Math.round(process.uptime()),
      ...snapshot,
    });
  } catch (err) {
    sendJson(res, 503, { ok: false, error: String(err) });
  }
}

export const healthRoutes = [
  { method: 'GET', path: '/', handler: root },
  { method: 'GET', path: '/health', handler: health },
  { method: 'GET', path: '/health/details', handler: details },
];
