// ملخص متجدد للمحادثة: بدل ما نبعت للموديل كل التاريخ، بنلخّص اللي فات
// كل عدد رسائل، والملخص بيتحط في البرومبت. التاريخ الكامل يفضل في الداتابيز.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';

const SUMMARY_PROMPT = `لخّص المحادثة دي في نقاط قصيرة جدًا (٥ نقاط بالكتير).
ركّز على: طلبات صاحبك المتكررة، قراراته، الأسماء والمواعيد المهمة، وأي حاجة لسه معلّقة.
من غير مقدمات، ومن غير كلام عن نفسك.`;

export async function currentSummary(userId) {
  const { rows } = await query(
    'SELECT summary, covered_until FROM summaries WHERE user_id = $1',
    [userId],
  );
  return rows[0] || null;
}

// عدد الرسايل الجديدة من آخر تلخيص.
async function newMessageCount(userId, coveredUntil) {
  const { rows } = await query(
    'SELECT count(*)::int AS c FROM messages WHERE user_id = $1 AND id > $2',
    [userId, coveredUntil || 0],
  );
  return rows[0]?.c || 0;
}

export async function maybeUpdateSummary(user) {
  const existing = await currentSummary(user.id);
  const covered = existing?.covered_until || 0;
  const pending = await newMessageCount(user.id, covered);
  if (pending < config.summaryEveryMessages) return { skipped: 'not enough messages', pending };

  const { rows: messages } = await query(
    `SELECT id, role, content FROM messages
      WHERE user_id = $1 AND id > $2 AND role IN ('user', 'assistant')
      ORDER BY id ASC LIMIT 60`,
    [user.id, covered],
  );
  if (!messages.length) return { skipped: 'nothing to summarize' };

  const transcript = messages
    .map((m) => `${m.role === 'user' ? 'صاحبك' : 'رفيق'}: ${String(m.content).slice(0, 500)}`)
    .join('\n');
  const previous = existing?.summary ? `ملخص سابق:\n${existing.summary}\n\n` : '';

  const result = await llm.complete({
    system: SUMMARY_PROMPT,
    messages: [{ role: 'user', content: `${previous}المحادثة الجديدة:\n${transcript}` }],
  });
  const summary = String(result.text || '').trim().slice(0, 2000);
  if (!summary) return { skipped: 'empty summary' };

  const lastId = messages[messages.length - 1].id;
  await query(
    `INSERT INTO summaries (user_id, summary, covered_until, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id) DO UPDATE SET summary = $2, covered_until = $3, updated_at = now()`,
    [user.id, summary, lastId],
  );
  logger.info('conversation summary updated', {
    source: 'summary.rolling',
    user_id: user.id,
    covered_until: lastId,
    messages: messages.length,
  });
  return { updated: true, covered_until: lastId, messages: messages.length };
}

export async function summaryBlock(userId) {
  const row = await currentSummary(userId);
  if (!row?.summary) return '';
  return `\n\nملخص المحادثة السابقة (سياق مختصر):\n${row.summary}`;
}
