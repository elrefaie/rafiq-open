// الأوتوميشن: المستخدم بيقول «كل يوم الساعة ٨ الصبح ابعتلي كذا»، والخدمة بتنفذ في ميعاده.
// الشكل هنا متعمّد إنه بسيط: جدول واحد + أداة واحدة + تِك في المجدول.
// الخطوة الجاية (لما نوسّع): نوع تاني من الأكشن بيشغّل رفيق نفسه (prompt) بدل نص ثابت.
import { query } from './db.js';
import { sendText } from './telegram-api.js';
import { logger } from './logger.js';

const EVERY = new Set(['daily', 'weekly']);
let tableReady = false;

// الجدول بيتعمل أول مرة بس؛ مفيش migration tooling في المشروع.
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

// '٨:٣٠' أو '8:30' أو '8' → '08:30' / '08:00'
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

const DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

export function describeAutomation(row) {
    const when = row.every === 'weekly'
      ? `كل ${DAYS[Number(row.weekday) || 0]} الساعة ${row.at_time}`
          : `كل يوم الساعة ${row.at_time}`;  return `«${row.title}» — ${when}${row.enabled ? '' : ' (متوقف)'}`;
}

export async function createAutomation(userId, { title, message, every = 'daily', atTime, weekday = null } = {}) {
    await ensureTable();
    const text = String(message || '').trim();
    const name = String(title || '').trim() || text.slice(0, 40);
    const kind = EVERY.has(String(every)) ? String(every) : 'daily';
    const time = normalizeTime(atTime);
    if (!text) return { ok: false, error: 'محتاج النص اللي أبعته في الميعاد.' };
    if (!time) return { ok: false, error: 'الوقت مش مفهوم. اكتبه زي 08:00 أو 20:30.' };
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

// التِك: بيشوف مين مستحق دلوقتي بتوقيت صاحبه، بيقفل عليه بـlast_run_on عشان ما يتبعتش مرتين، وبعدين بيبعت.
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
          if (!claim.rowCount) continue; // اتبعت خلاص النهاردة
          try {
                  if (!row.chat_id) throw new Error('المستخدم مش مربوط بشات تليجرام');
                  await deliver(row);
                  sent.push(row.id);
          } catch (err) {
                  logger.error('failed to send automation', err, { source: 'scheduler.automations', automation_id: row.id, user_id: row.user_id });
                  // نرجّع الميعاد عشان يحاول تاني بكرة بدل ما يضيع
                  await query('UPDATE automations SET last_run_on = NULL WHERE id = $1', [row.id]).catch(() => {});
          }
    }
    return { checked: rows.length, sent };
}
// تنفيذ الأوتوميشن: نص ثابت، أو طلب بيتنفذ بكل أدوات رفيق وذاكرته.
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
// أوتوميشن من نوع «شغّل رفيق»: الطلب بيتنفذ في الميعاد بنفس مسار الرسايل العادي.
export async function createPromptAutomation(userId, { title, prompt, every = 'daily', atTime, weekday = null } = {}) {
      await ensureTable();
      const text = String(prompt || '').trim();
      const time = normalizeTime(atTime);
      if (!text) return { ok: false, error: 'محتاج الطلب اللي أعمله في الميعاد.' };
      if (!time) return { ok: false, error: 'الوقت مش مفهوم. اكتبه زي 08:00 أو 20:30.' };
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
