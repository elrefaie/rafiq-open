// التزامات المالك: النقاط القابلة للتنفيذ اللي مسؤولها هو، من الاجتماعات.
// ده غير التذكيرات: التذكير بيبعت في ميعاد، الالتزام بيفضل في القايمة لحد ما يتقفل.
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

// بلوك بيتحط في برومبت رفيق، عشان سؤال «إيه اللي عليّا؟» يتجاوب من البيانات
// الحقيقية من غير ما يعتمد على اختيار الأداة.
export async function tasksBlock(userId) {
  const rows = await listOpenTasks(userId, 12);
  if (!rows.length) return '\n- مفيش التزامات مفتوحة على صاحبك من الاجتماعات دلوقتي. لو سأل «إيه اللي عليّا؟» قول كده.';
  const lines = rows.map((r) => `- ${r.text}${r.due_text ? ` (الموعد اللي اتقال: ${r.due_text})` : ''}${r.meeting_title ? ` — من اجتماع «${r.meeting_title}»` : ''} [task ${r.id}]`);
  return `\n- التزامات صاحبك المفتوحة من الاجتماعات (دي بيانات حقيقية من تسجيلاته، استخدمها لما يسأل «إيه اللي عليّا؟» أو «مهامي»):\n${lines.join('\n')}`;
}

export { isOwnerName };
