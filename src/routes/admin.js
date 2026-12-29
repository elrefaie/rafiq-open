import { config } from '../config.js';
import { recentErrors } from '../db.js';
import { sendJson } from '../http.js';
import { setWebhook } from '../telegram.js';
import { usageReport } from '../usage.js';

async function errors(req, res, url) {
  if (!config.adminToken) return sendJson(res, 503, { ok: false, error: 'RF_ADMIN_TOKEN is not set' });
  if ((req.headers.authorization || '') !== `Bearer ${config.adminToken}`) {
    return sendJson(res, 401, { ok: false });
  }
  const list = await recentErrors(Number(url.searchParams.get('limit') || 20));
  return sendJson(res, 200, { ok: true, errors: list });
}

// Called after the domain is set up, in case the webhook did not register on the first start
async function registerWebhook(req, res) {
  if (!config.adminToken) return sendJson(res, 503, { ok: false, error: 'RF_ADMIN_TOKEN is not set' });
  if ((req.headers.authorization || '') !== `Bearer ${config.adminToken}`) {
    return sendJson(res, 401, { ok: false });
  }
  try {
    const result = await setWebhook();
    return sendJson(res, 200, { ok: true, result });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: String(err) });
  }
}

// The owner only: every user's usage today plus the errors of the last 24 hours.
async function usage(req, res, url) {
  if (!config.adminToken) return sendJson(res, 503, { ok: false, error: 'RF_ADMIN_TOKEN is not set' });
  if ((req.headers.authorization || '') !== `Bearer ${config.adminToken}`) {
    return sendJson(res, 401, { ok: false });
  }
  const users = await usageReport(config.timezone);
  return sendJson(res, 200, { ok: true, day: new Date().toISOString().slice(0, 10), users });
}

export const adminRoutes = [
  { method: 'GET', path: '/admin/errors', handler: errors },
  { method: 'POST', path: '/admin/set-webhook', handler: registerWebhook },
  { method: 'GET', path: '/admin/usage', handler: usage },
];
