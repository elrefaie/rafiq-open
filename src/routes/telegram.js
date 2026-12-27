import { config } from '../config.js';
import { readBody, sendJson } from '../http.js';
import { logger } from '../logger.js';
import { claimUpdate, processUpdate } from '../telegram.js';

async function webhook(req, res) {
  if (config.telegram.webhookSecret) {
    const provided = req.headers['x-telegram-bot-api-secret-token'];
    if (provided !== config.telegram.webhookSecret) {
      logger.warn('webhook call with a bad secret', { source: 'server.webhook' });
      sendJson(res, 401, { ok: false });
      return;
    }
  }

  let update;
  try {
    update = JSON.parse(await readBody(req));
  } catch (err) {
    logger.warn('bad webhook body', { source: 'server.webhook', error: String(err) });
    sendJson(res, 400, { ok: false });
    return;
  }

  try {
    const fresh = await claimUpdate(update.update_id);
    if (!fresh) {
      sendJson(res, 200, { ok: true, duplicate: true });
      return;
    }
  } catch (err) {
    logger.error('failed to record update', err, { source: 'server.webhook' });
  }

  // Telegram needs a quick 200, and the work happens after it.
  sendJson(res, 200, { ok: true });
  processUpdate(update).catch((err) =>
    logger.error('update processing failed', err, { source: 'server.webhook' }),
  );
}

export const telegramRoutes = [{ method: 'POST', path: '/telegram/webhook', handler: webhook }];
