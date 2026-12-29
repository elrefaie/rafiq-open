// Keyword automation: the user says "when I write this word, do that", and it runs as soon as the word appears in their message.
import { query } from './db.js';
import { logger } from './logger.js';

async function ensureColumns() {
  await query("ALTER TABLE automations ADD COLUMN IF NOT EXISTS \"trigger\" text NOT NULL DEFAULT 'time'");
  await query('ALTER TABLE automations ADD COLUMN IF NOT EXISTS keyword text');
}

export async function createKeywordAutomation(userId, { title, message, keyword } = {}) {
  await ensureColumns();
  const text = String(message || '').trim();
  const key = String(keyword || '').trim();
  const name = String(title || '').trim() || text.slice(0, 40);
  if (!text) return { ok: false, error: 'The text to send when the word appears is needed.' };
  if (!key) return { ok: false, error: 'The word to trigger on is needed.' };
  const { rows } = await query(
    'INSERT INTO automations (user_id, title, message, every, at_time, weekday, "trigger", keyword) VALUES ($1, $2, $3, $4, $5, NULL, $6, $7) RETURNING id, title, message, keyword, enabled',
    [userId, name.slice(0, 80), text.slice(0, 800), 'daily', '00:00', 'keyword', key.slice(0, 60)],
  );
  return { ok: true, automation: rows[0], summary: `"${name.slice(0, 80)}" - when you write "${key.slice(0, 60)}"` };
}

// Called from processUpdate once the sender is confirmed to be an active member. Reads keyword automations only.
export async function fireKeywordAutomations(user, text) {
  const body = String(text || '').trim().toLowerCase();
  if (!user || !user.id || !body) return { fired: [] };
  await ensureColumns();
  const { rows } = await query(
    'SELECT id, title, message, keyword FROM automations WHERE user_id = $1 AND enabled = true AND "trigger" = $2 AND keyword IS NOT NULL AND keyword <> \'\'',
    [user.id, 'keyword'],
  );
  const fired = [];
  for (const row of rows) {
    const key = String(row.keyword || '').trim().toLowerCase();
    if (!key || !body.includes(key)) continue;
    try {
      const { sendText } = await import('./telegram-api.js');
      await sendText(user.chat_id, row.message);
      fired.push(row.id);
    } catch (err) {
      logger.error('failed to fire keyword automation', err, { source: 'automations.keyword', automation_id: row.id, user_id: user.id });
    }
  }
  return { fired };
}
