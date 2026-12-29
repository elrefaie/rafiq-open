import { config } from '../config.js';
import { query } from '../db.js';
import { formatLocalFull, parseWhen } from '../time.js';

export async function setReminder(args, user) {
  const text = String(args?.text || '').trim();
  if (!text) return { ok: false, error: 'The reminder text is required.' };
  const tz = user.timezone || config.timezone;

  let due = null;
  const minutes = Number(args?.minutes_from_now);
  if (Number.isFinite(minutes) && minutes > 0) {
    due = new Date(Date.now() + minutes * 60_000);
  } else {
    const parsed = parseWhen(args?.when, { tz });
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Cannot understand the time "${args?.when ?? ''}". ${parsed.error} Ask for the exact time or send an ISO value like 2026-12-17T09:00.`,
      };
    }
    due = parsed.due;
  }

  const { rows } = await query(
    'INSERT INTO reminders (user_id, text, due_at) VALUES ($1,$2,$3) RETURNING id, due_at',
    [user.id, text, due],
  );
  return {
    ok: true,
    reminder_id: rows[0].id,
    due_at_iso: new Date(rows[0].due_at).toISOString(),
    due_at_local: formatLocalFull(new Date(rows[0].due_at), tz),
    message: 'Reminder saved.',
  };
}
