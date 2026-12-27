// Managing the user's data: reminders and notes. Every function takes a userId and filters on it
// in the same query, so even if the model sends a wrong id there is no way to reach another user's
// data. Deleting and cancelling happen here only after the user presses confirm.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { removeNoteFile } from './notes.js';
import { formatLocalFull, parseWhen } from './time.js';

export async function listReminders(userId, { limit = 10 } = {}) {
  const { rows } = await query(
    `SELECT id, text, due_at
       FROM reminders
      WHERE user_id = $1 AND status = 'pending'
      ORDER BY due_at ASC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

export async function listNotes(userId, { limit = 10 } = {}) {
  const { rows } = await query(
    `SELECT id, title, body, tags, created_at
       FROM notes
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

export async function findReminder(userId, id) {
  const { rows } = await query(
    'SELECT id, text, due_at, status FROM reminders WHERE id = $1 AND user_id = $2',
    [id, userId],
  );
  return rows[0] || null;
}

export async function findNote(userId, id) {
  const { rows } = await query(
    'SELECT id, title, body, tags, slug FROM notes WHERE id = $1 AND user_id = $2',
    [id, userId],
  );
  return rows[0] || null;
}

export async function editReminder(userId, id, { text = null, when = null, tz = config.timezone } = {}) {
  const current = await findReminder(userId, id);
  if (!current) return { ok: false, error: 'There is no reminder with that id on your account.' };
  if (current.status !== 'pending') return { ok: false, error: 'That reminder is not pending anyway.' };

  let due = current.due_at;
  if (when) {
    const parsed = parseWhen(when, { tz });
    if (!parsed.ok) return { ok: false, error: `Cannot understand the time "${when}". ${parsed.error}` };
    due = parsed.due;
  }
  const newText = text ? String(text).trim() : current.text;
  const { rows } = await query(
    `UPDATE reminders SET text = $1, due_at = $2
      WHERE id = $3 AND user_id = $4 AND status = 'pending'
      RETURNING id, text, due_at`,
    [newText, due, id, userId],
  );
  if (!rows.length) return { ok: false, error: 'That reminder was already changed.' };
  return {
    ok: true,
    reminder: rows[0],
    due_at_local: formatLocalFull(new Date(rows[0].due_at), tz),
  };
}

export async function editNote(userId, id, { title = null, body = null, tags = null } = {}) {
  const current = await findNote(userId, id);
  if (!current) return { ok: false, error: 'There is no note with that id on your account.' };
  const { rows } = await query(
    `UPDATE notes
        SET title = $1, body = $2, tags = $3, updated_at = now()
      WHERE id = $4 AND user_id = $5
      RETURNING id, title, body, tags`,
    [title ? String(title).trim() : current.title, body ? String(body) : current.body, tags || current.tags, id, userId],
  );
  return { ok: true, note: rows[0] };
}

// Cancelling is not deleting: the reminder stays in the database with status canceled, so if the
// user made a mistake they can confirm it existed and what happened to it.
export async function cancelReminder(userId, id) {
  const { rows } = await query(
    `UPDATE reminders SET status = 'canceled'
      WHERE id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING id, text, due_at`,
    [id, userId],
  );
  return rows[0] || null;
}

export async function deleteNote(userId, id) {
  const { rows } = await query(
    'DELETE FROM notes WHERE id = $1 AND user_id = $2 RETURNING id, title, slug',
    [id, userId],
  );
  const removed = rows[0];
  if (removed) await removeNoteFile(removed.slug);
  logger.info('note deleted', { source: 'manage.deleteNote', id: removed?.id || null });
  return removed || null;
}

export function formatManageList({ reminders = [], notes = [], tz = config.timezone } = {}) {
  const lines = [];
  if (reminders.length) {
    lines.push('⏰ Pending reminders:');
    for (const row of reminders) {
      lines.push(`• [${row.id}] ${row.text} — ${formatLocalFull(new Date(row.due_at), tz)}`);
    }
  } else {
    lines.push('⏰ No pending reminders.');
  }
  lines.push('');
  if (notes.length) {
    lines.push('📝 Latest notes:');
    for (const row of notes) {
      const first = String(row.body || '').split('\n')[0].slice(0, 60);
      lines.push(`• [${row.id}] ${row.title}${first && first !== row.title ? ` — ${first}` : ''}`);
    }
  } else {
    lines.push('📝 No notes.');
  }
  return lines.join('\n');
}
