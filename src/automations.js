// Automations: the user says "every day at 8am send me X", and the service runs it at that time.
// The shape here is deliberately simple: one table, one tool and one tick in the scheduler.
// Next step (when we expand): another action type that runs Rafiq itself (prompt) instead of fixed text.
import { query } from './db.js';
import { sendText } from './telegram-api.js';
import { logger } from './logger.js';

const EVERY = new Set(['daily', 'weekly']);
let tableReady = false;

// The table is created the first time only; there is no migration tooling in the project.
async function ensureTable() {
    if (tableReady) return;
    await query(`CREATE TABLE IF NOT EXISTS automations (
        id serial PRIMARY KEY,
            user_id integer NOT NULL,
                title text NOT NULL,
                    message text NOT NULL,
                        every text NOT NULL,
                            at_time text NOT NULL,
                                weekday integer,
                                    enabled boolean NOT NULL DEFAULT true,
                                        last_run_on date,    created_at timestamptz NOT NULL DEFAULT now()
                                          )`);
    await query("ALTER TABLE automations ADD COLUMN IF NOT EXISTS action_type text NOT NULL DEFAULT 'message'"); await query("ALTER TABLE automations ADD COLUMN IF NOT EXISTS \"trigger\" text NOT NULL DEFAULT 'time'"); await query('ALTER TABLE automations ADD COLUMN IF NOT EXISTS keyword text'); tableReady = true;
}

// '8:30' or '8' -> '08:30' / '08:00'
export function normalizeTime(raw) {
    const text = String(raw || '').trim();
    const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(text);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = match[2] ? Number(match[2]) : 0;
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours > 23 || minutes > 59) return null;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function describeAutomation(row) {
    const when = row.every === 'weekly'
      ? `every ${DAYS[Number(row.weekday) || 0]} at ${row.at_time}`
          : `every day at ${row.at_time}`;  return `"${row.title}" - ${when}${row.enabled ? '' : ' (paused)'}`;
}

export async function createAutomation(userId, { title, message, every = 'daily', atTime, weekday = null } = {}) {
    await ensureTable();
    const text = String(message || '').trim();
    const name = String(title || '').trim() || text.slice(0, 40);
    const kind = EVERY.has(String(every)) ? String(every) : 'daily';
    const time = normalizeTime(atTime);
    if (!text) return { ok: false, error: 'The text to send at that time is needed.' };
    if (!time) return { ok: false, error: 'That time is not clear. Write it like 08:00 or 20:30.' };
    const day = kind === 'weekly' ? Math.min(6, Math.max(0, Number(weekday) || 0)) : null;
    const { rows } = await query(
          `INSERT INTO automations (user_id, title, message, every, at_time, weekday)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, title, message, every, at_time, weekday, enabled`,    [userId, name.slice(0, 80), text.slice(0, 800), kind, time, day],
        );
    return { ok: true, automation: rows[0], summary: describeAutomation(rows[0]) };
}

export async function listAutomations(userId) {
    await ensureTable();
    const { rows } = await query(
          'SELECT id, title, message, every, at_time, weekday, enabled, last_run_on, "trigger", keyword FROM automations WHERE user_id = $1 ORDER BY id',
          [userId],
        );
    return rows;
}

export async function deleteAutomation(userId, id) {
    await ensureTable();
    const { rowCount } = await query('DELETE FROM automations WHERE id = $1 AND user_id = $2', [Number(id) || 0, userId]);
    return rowCount > 0;
}

// The tick: finds who is due now in their own timezone, claims it with last_run_on so it is not sent twice, then sends.
export async function tickAutomations(now = new Date()) {
    await ensureTable();
    const { rows } = await query(    `SELECT a.id, a.user_id, a.title, a.message, a.every, a.at_time, a.weekday,
                u.chat_id, u.timezone,
                            to_char($1::timestamptz AT TIME ZONE COALESCE(u.timezone, 'Africa/Cairo'), 'HH24:MI') AS local_time,
                                        ($1::timestamptz AT TIME ZONE COALESCE(u.timezone, 'Africa/Cairo'))::date AS local_date,
                                                    EXTRACT(DOW FROM ($1::timestamptz AT TIME ZONE COALESCE(u.timezone, 'Africa/Cairo')))::int AS local_dow
                                                           FROM automations a
                                                                  JOIN users u ON u.id = a.user_id
                                                                        WHERE a.enabled = true AND a."trigger" = 'time'
                                                                              ORDER BY a.id`,
                                         [now],
                                       );
    const due = rows.filter((row) => {
          if (row.local_time < row.at_time) return false;
          if (row.every === 'weekly' && Number(row.local_dow) !== Number(row.weekday)) return false;
          return true;
    });
    const sent = [];
    for (const row of due) {
          const claim = await query(      `UPDATE automations SET last_run_on = $2::date
                  WHERE id = $1 AND (last_run_on IS NULL OR last_run_on <> $2::date)
                          RETURNING id`,
                                                [row.id, row.local_date],
                                              );
          if (!claim.rowCount) continue; // already sent today
          try {
                  if (!row.chat_id) throw new Error('The user is not linked to a Telegram chat');
                  await deliver(row);
                  sent.push(row.id);
          } catch (err) {
                  logger.error('failed to send automation', err, { source: 'scheduler.automations', automation_id: row.id, user_id: row.user_id });
                  // Put the time back so it tries again tomorrow instead of getting lost
                  await query('UPDATE automations SET last_run_on = NULL WHERE id = $1', [row.id]).catch(() => {});
          }
    }
    return { checked: rows.length, sent };
}
// Running an automation: fixed text, or a request that runs with all of Rafiq's tools and memory.
async function deliver(row) {
      const { rows } = await query('SELECT action_type FROM automations WHERE id = $1', [row.id]);
      const actionType = rows[0]?.action_type || 'message';
      if (actionType !== 'prompt') {
              await sendText(row.chat_id, row.message);
              return;
      }
      const { runAutomationPrompt } = await import('./telegram.js');
      const { runInAutomation } = await import('./automation-context.js'); await runInAutomation(() => runAutomationPrompt(row.chat_id, row.message));
}
// An automation of the "run Rafiq" kind: the request runs at that time through the normal message path.
export async function createPromptAutomation(userId, { title, prompt, every = 'daily', atTime, weekday = null } = {}) {
      await ensureTable();
      const text = String(prompt || '').trim();
      const time = normalizeTime(atTime);
      if (!text) return { ok: false, error: 'The request to run at that time is needed.' };
      if (!time) return { ok: false, error: 'That time is not clear. Write it like 08:00 or 20:30.' };
      const kind = EVERY.has(String(every)) ? String(every) : 'daily';
      const day = kind === 'weekly' ? Math.min(6, Math.max(0, Number(weekday) || 0)) : null;
      const name = String(title || '').trim() || text.slice(0, 40);
      const { rows } = await query(
              `INSERT INTO automations (user_id, title, message, every, at_time, weekday, action_type)
                   VALUES ($1, $2, $3, $4, $5, $6, 'prompt') RETURNING id, title, message, every, at_time, weekday, enabled, action_type`,
              [userId, name.slice(0, 80), text.slice(0, 800), kind, time, day],
            );
      return { ok: true, automation: rows[0], summary: describeAutomation(rows[0]) };
}
