import { config } from './config.js';
import { query } from './db.js';
import * as llm from './llm/index.js';
import { formatLocal, todayRange } from './time.js';

export async function buildDailySummary(user) {
  const tz = user.timezone || config.timezone;
  const { start, end } = todayRange(new Date(), tz);

  const messages = await query(
    `SELECT role, content FROM messages
      WHERE user_id = $1 AND role IN ('user','assistant') AND content <> ''
        AND created_at >= $2 AND created_at < $3
      ORDER BY id`,
    [user.id, start, end],
  );
  const notes = await query(
    'SELECT title, body FROM notes WHERE user_id = $1 AND created_at >= $2 AND created_at < $3 ORDER BY id',
    [user.id, start, end],
  );
  const reminders = await query(
    'SELECT text, due_at, status FROM reminders WHERE user_id = $1 AND due_at >= $2 AND due_at < $3 ORDER BY due_at',
    [user.id, start, end],
  );

  const counts = {
    messages: messages.rowCount,
    notes: notes.rowCount,
    reminders: reminders.rowCount,
  };
  const today = formatLocal(new Date(), tz);

  if (!counts.messages && !counts.notes && !counts.reminders) {
    return { summary: `No activity recorded today (${today}).`, counts };
  }

  const transcript = messages.rows
    .map((r) => `${r.role === 'user' ? 'Owner' : 'Rafiq'}: ${r.content}`)
    .join('\n')
    .slice(-6000);
  const notesText =
    notes.rows.map((n) => `- ${n.title}: ${n.body.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n') ||
    'none';
  const remindersText =
    reminders.rows
      .map((r) => `- ${r.text} (${formatLocal(new Date(r.due_at), tz)} — ${r.status})`)
      .join('\n') || 'none';

  const prompt = `Day: ${today}
Messages: ${counts.messages} - New notes: ${counts.notes} - Reminders: ${counts.reminders}

Conversation:
${transcript}

New notes:
${notesText}

Reminders:
${remindersText}

Write the day's summary in 3 to 6 lines: what mattered most, anything that needs follow-up, and any upcoming reminder.`;

  const res = await llm.complete({
    system:
      'You write a short daily summary for your owner. Direct, no preamble, no exaggeration, bullet points only.',
    messages: [{ role: 'user', content: prompt }],
    tools: [],
  });

  return { summary: res.text || 'Could not produce a summary right now.', counts };
}
