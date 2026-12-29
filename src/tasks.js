// The owner's commitments: the actionable points assigned to them, from meetings.
// These are not reminders: a reminder fires at a time, a commitment stays on the list until it is closed.
import { query } from './db.js';
import { isOwnerName } from './identity.js';

export async function addMeetingTasks(userId, meetingId, points) {
  let added = 0;
  const mine = (points || []).filter((p) => p && p.actionable && p.mine);
  for (const [i, point] of mine.entries()) {
    const key = `p${i}`;
    const { rowCount } = await query(
      `INSERT INTO tasks (user_id, text, due_text, meeting_id, point_key)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT DO NOTHING`,
      [userId, String(point.text || '').slice(0, 500), point.due ? String(point.due).slice(0, 120) : null, meetingId, key],
    );
    added += rowCount || 0;
  }
  return added;
}

export async function listOpenTasks(userId, limit = 20) {
  const { rows } = await query(
    `SELECT t.id, t.text, t.due_text, t.status, t.created_at, m.title AS meeting_title, m.id AS meeting_id
       FROM tasks t LEFT JOIN meetings m ON m.id = t.meeting_id
      WHERE t.user_id = $1 AND t.status = 'open'
      ORDER BY t.id DESC LIMIT $2`,
    [userId, Math.min(Number(limit) || 20, 100)],
  );
  return rows;
}

export async function tasksForMeeting(userId, meetingId) {
  const { rows } = await query(
    "SELECT id, text, due_text, status FROM tasks WHERE user_id = $1 AND meeting_id = $2 ORDER BY id",
    [userId, meetingId],
  );
  return rows;
}

export async function completeTask(userId, taskId) {
  const { rowCount } = await query(
    "UPDATE tasks SET status = 'done', done_at = now() WHERE id = $1 AND user_id = $2 AND status = 'open'",
    [Number(taskId) || 0, userId],
  );
  return Boolean(rowCount);
}

// A block injected into Rafiq's prompt, so "what is on me?" is answered from real data without
// depending on the model choosing the tool.
export async function tasksBlock(userId) {
  const rows = await listOpenTasks(userId, 12);
  if (!rows.length) return '\n- There are no open commitments from meetings for your owner right now. If they ask "what is on me?", say that.';
  const lines = rows.map((r) => `- ${r.text}${r.due_text ? ` (date mentioned: ${r.due_text})` : ''}${r.meeting_title ? ` - from the meeting "${r.meeting_title}"` : ''} [task ${r.id}]`);
  return `\n- Your owner's open commitments from meetings (real data from their recordings; use it when they ask "what is on me?" or "my tasks"):\n${lines.join('\n')}`;
}

export { isOwnerName };
