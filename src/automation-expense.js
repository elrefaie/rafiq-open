// أوتوميشن المصروف: بيتنفذ لما المستخدم يأكد إنه سجّل مصروف.
import { query } from './db.js';
import { sendText } from './telegram-api.js';
import { logger } from './logger.js';

export async function createExpenseAutomation(userId, { title, message } = {}) {
  const text = String(message || '').trim();
  const name = String(title || '').trim() || text.slice(0, 40);
  if (!text) return { ok: false, error: 'محتاج النص اللي أبعته لما أسجل مصروف.' };
  await query("ALTER TABLE automations ADD COLUMN IF NOT EXISTS \"trigger\" text NOT NULL DEFAULT 'time'");
  const { rows } = await query(
    'INSERT INTO automations (user_id, title, message, every, at_time, weekday, "trigger") VALUES ($1, $2, $3, $4, $5, NULL, $6) RETURNING id, title, message, enabled',
    [userId, name.slice(0, 80), text.slice(0, 800), 'daily', '00:00', 'expense'],
  );
  return { ok: true, automation: rows[0], summary: `«${name.slice(0, 80)}» — لما أسجل مصروف` };
}

// بيتنده من expenses.setStatus بعد التأكيد. بيبعت لصاحب الأوتوميشن بس.
export async function fireExpenseAutomations(userId, expense = {}) {
  if (!userId) return { fired: [] };
  const { rows: users } = await query('SELECT id, chat_id FROM users WHERE id = $1', [userId]);
  const user = users[0];
  if (!user || !user.chat_id) return { fired: [] };
  const { rows } = await query(
    'SELECT id, message FROM automations WHERE user_id = $1 AND enabled = true AND "trigger" = $2',
    [userId, 'expense'],
  );
  const fired = [];
  for (const row of rows) {
    try {
      await sendText(user.chat_id, row.message);
      fired.push(row.id);
    } catch (err) {
      logger.error('failed to fire expense automation', err, { source: 'automations.expense', automation_id: row.id, user_id: userId });
    }
  }
  if (fired.length) {
    logger.info('expense automation fired', { source: 'automations.expense', user_id: userId, fired, expense_id: expense.id });
  }
  return { fired };
}
