// التطوير الذاتي اليومي: جولة واحدة كل يوم بتراجع أخطاء اليوم الحقيقي
// (أدوات فشلت، طلبات وقعت، وردود ادّعت إنجاز من غير أداة ناجحة)،
// وتطلع دروس عملية تتخزن كقواعد في جدول facts عشان تتحقن في البرومبت
// على طول من غير ما نلمس ملفات الكود.
import crypto from 'node:crypto';
import { config } from './config.js';
import { query, saveError } from './db.js';
import { logger } from './logger.js';
import { complete } from './llm/index.js';
import { sendText } from './telegram.js';
import { dayKey, partsInTz } from './time.js';

const RUN_AT_MINUTES = 30; // 00:30 بالتوقيت المحلي لصاحب الحساب
const MAX_LESSONS = 12;
const LESSON_PREFIX = 'درس:';
let timer = null;

async function ensureTable() {
  await query(`CREATE TABLE IF NOT EXISTS lessons (
    id serial PRIMARY KEY,
    user_id integer NOT NULL,
    day text NOT NULL,
    lesson text NOT NULL,
    hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
}

async function ownerUser() {
  const { rows } = await query(
    "SELECT id, chat_id, timezone FROM users WHERE role = 'owner' ORDER BY id LIMIT 1",
  );
  return rows[0] || null;
}

async function collectDay(userId, since) {
  const errors = await query(
    'SELECT source, left(message, 200) AS message FROM error_log WHERE created_at >= $1 ORDER BY id DESC LIMIT 40',
    [since],
  );
  const toolErrors = await query(
    `SELECT tool_name, left(content, 200) AS content FROM messages
      WHERE user_id = $1 AND role = 'tool' AND created_at >= $2 AND content LIKE '%"ok":false%'
      ORDER BY id DESC LIMIT 30`,
    [userId, since],
  );
  const claims = await query(
    `SELECT left(content, 240) AS content FROM messages
      WHERE user_id = $1 AND role = 'assistant' AND created_at >= $2
        AND (content LIKE '%اتعمل%' OR content LIKE '%عملت%' OR content LIKE '%ظبطت%' OR content LIKE '%بعتت%' OR content LIKE '%خلصت%')
      ORDER BY id DESC LIMIT 20`,
    [userId, since],
  );
  const okTools = await query(
    `SELECT count(*)::int AS c FROM messages
      WHERE user_id = $1 AND role = 'tool' AND created_at >= $2 AND content LIKE '%"ok":true%'`,
    [userId, since],
  );
  return {
    errors: errors.rows,
    toolErrors: toolErrors.rows,
    claims: claims.rows,
    okTools: okTools.rows[0]?.c || 0,
  };
}

function hashOf(text) {
  return crypto.createHash('sha1').update(String(text).trim()).digest('hex');
}

function parseLessons(raw) {
  const text = String(raw || '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === 'string' ? item : item?.rule || item?.lesson || ''))
      .map((item) => String(item).trim())
      .filter((item) => item.length >= 10 && item.length <= 240)
      .slice(0, 5);
  } catch {
    return [];
  }
}

async function saveLesson(userId, day, lesson) {
  const hash = hashOf(lesson);
  const inserted = await query(
    'INSERT INTO lessons (user_id, day, lesson, hash) VALUES ($1,$2,$3,$4) ON CONFLICT (hash) DO NOTHING RETURNING id',
    [userId, day, lesson, hash],
  );
  if (!inserted.rows.length) return false;
  const fact = `${LESSON_PREFIX} ${lesson}`;
  await query(
    `INSERT INTO facts (user_id, fact, active) VALUES ($1,$2,true)
     ON CONFLICT DO NOTHING`,
    [userId, fact],
  ).catch(async () => {
    // لو مفيش قيد فريد على facts، بنكتب عادي.
    await query('INSERT INTO facts (user_id, fact, active) VALUES ($1,$2,true)', [userId, fact]);
  });
  return true;
}

// بنسيب آخر MAX_LESSONS درس بس فعّالين، والباقي بيتشال من البرومبت (بيفضل في lessons كسجل).
async function pruneLessons(userId) {
  const { rows } = await query(
    `SELECT id FROM facts WHERE user_id = $1 AND fact LIKE $2 ORDER BY updated_at DESC NULLS LAST, id DESC`,
    [userId, `${LESSON_PREFIX}%`],
  );
  const stale = rows.slice(MAX_LESSONS).map((row) => row.id);
  if (!stale.length) return 0;
  await query('UPDATE facts SET active = false WHERE id = ANY($1::bigint[])', [stale]);
  return stale.length;
}

const MAX_LESSON_ATTEMPTS = 3;

async function markDay(today) {
  await query(
    "INSERT INTO settings (key, value) VALUES ('lessons_day', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [today],
  );
}

// عدّاد محاولات فاشلة لليوم الحالي. بيتصفّر أول ما اليوم يتغيّر.
async function bumpAttempts(today) {
  const { rows } = await query("SELECT value FROM settings WHERE key = 'lessons_attempts'");
  let parsed = null;
  try {
    parsed = rows[0]?.value ? JSON.parse(rows[0].value) : null;
  } catch {
    parsed = null;
  }
  const count = parsed && parsed.day === today ? Number(parsed.count || 0) + 1 : 1;
  await query(
    "INSERT INTO settings (key, value) VALUES ('lessons_attempts', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify({ day: today, count })],
  );
  return count;
}

export async function runDailyLessons(now = new Date()) {
  await ensureTable();
  const owner = await ownerUser();
  if (!owner?.chat_id) {
    logger.warn('daily lessons: no owner chat_id, cannot report', { source: 'lessons' });
    return { skipped: 'no-owner-chat' };
  }
  const tz = owner.timezone || config.timezone;
  const p = partsInTz(now, tz);
  if (p.hour * 60 + p.minute < RUN_AT_MINUTES) return { skipped: 'too-early' };

  const today = dayKey(now, tz);
  const done = await query("SELECT value FROM settings WHERE key = 'lessons_day'");
  if (done.rows[0]?.value === today) return { skipped: 'already-done', day: today };

  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const day = await collectDay(owner.id, since);
  const total = day.errors.length + day.toolErrors.length;
  if (!total && !day.claims.length) {
    await markDay(today);
    return { skipped: 'quiet-day', day: today };
  }

  const prompt = [
    'دي أخطاء النهاردة من سجلات رفيق (اسمه رفيق، مساعد شخصي).',
    `أخطاء السيرفر (${day.errors.length}):`,
    day.errors.map((row) => `- [${row.source}] ${row.message}`).join('\n') || '- مفيش',
    `أدوات رجعت فشل (${day.toolErrors.length}):`,
    day.toolErrors.map((row) => `- ${row.tool_name}: ${row.content}`).join('\n') || '- مفيش',
    `عدد نداءات الأدوات الناجحة: ${day.okTools}`,
    `ردود فيها ادعاء إنجاز (${day.claims.length}):`,
    day.claims.map((row) => `- ${row.content}`).join('\n') || '- مفيش',
    '',
    'اكتب من ٣ لـ ٥ دروس عملية قصيرة بالعربي المصري، كل درس قاعدة واحدة تمنع تكرار الغلط (مش وصف عام).',
    'رجّع JSON array من strings بس، من غير أي كلام تاني. مثال: ["قبل ما أقول إن اللينك شغال، أتأكد بطلب فعلي وأذكر كود الحالة."]',
  ].join('\n');

  let raw = '';
  try {
    const res = await complete({
      system: 'انت بتراجع أخطاء يوم واحد في مساعد شخصي وتطلع قواعد عملية. ردك JSON array من strings بس.',
      messages: [{ role: 'user', content: prompt }],
    });
    raw = String(res?.text || res?.content || '');
  } catch (err) {
    // فشل الموديل مايفضلش يعيد كل ١٠ دقايق من غير ما حد ياخد باله: بنعدّ
    // المحاولات، وبعد ٣ بنوقف لليوم ونكتب الخطأ في error_log مرة واحدة.
    const attempts = await bumpAttempts(today);
    logger.error('daily lessons: model call failed', err, { source: 'lessons', attempts });
    if (attempts >= MAX_LESSON_ATTEMPTS) {
      await markDay(today);
      logger.error('daily lessons: giving up for today', new Error(`failed ${attempts} times`), {
        source: 'lessons',
        day: today,
      });
      return { skipped: 'model-failed-final', attempts };
    }
    return { skipped: 'model-failed', attempts };
  }

  const lessons = parseLessons(raw);
  const saved = [];
  for (const lesson of lessons) {
    if (await saveLesson(owner.id, today, lesson)) saved.push(lesson);
  }
  const pruned = await pruneLessons(owner.id);

  await markDay(today);

  const lines = [
    `🧠 مراجعة النهاردة: ${total} خطأ و${day.claims.length} رد محتاج مراجعة.`,
    saved.length ? `اتكتب ${saved.length} درس جديد:` : 'مفيش درس جديد اتحفظ (الدروس مكررة).',
    ...saved.map((lesson) => `• ${lesson}`),
  ];
  if (pruned) lines.push(`(اتشال ${pruned} درس قديم من البرومبت، لسه في السجل.)`);
  try {
    await sendText(owner.chat_id, lines.join('\n'));
  } catch (err) {
    logger.error('daily lessons: send failed', err, { source: 'lessons' });
  }
  logger.info('daily lessons done', {
    source: 'lessons',
    day: today,
    errors: total,
    claims: day.claims.length,
    saved: saved.length,
    pruned,
  });
  return { day: today, errors: total, claims: day.claims.length, saved: saved.length, pruned };
}

// فحص يومي بسيط: آخر دايجست أخبار لازم يكون أحدث من ٢٤ ساعة.
// الصمت اللي حصل ٣ أيام (مصدر RSS مات) مايتكررش من غير ما حد ياخد باله.
const DIGEST_CHECK_AT = 9 * 60; // 09:00 بالتوقيت المحلي

export async function checkNewsDigest(now = new Date()) {
  const owner = await ownerUser();
  if (!owner?.chat_id) {
    logger.warn('digest check: no owner chat_id', { source: 'lessons' });
    return { skipped: 'no-owner-chat' };
  }
  const tz = owner.timezone || config.timezone;
  const p = partsInTz(now, tz);
  if (p.hour * 60 + p.minute < DIGEST_CHECK_AT) return { skipped: 'too-early' };
  const today = dayKey(now, tz);
  const done = await query("SELECT value FROM settings WHERE key = 'digest_check_day'");
  if (done.rows[0]?.value === today) return { skipped: 'already-done' };
  await query(
    "INSERT INTO settings (key, value) VALUES ('digest_check_day', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [today],
  );

  const { rows } = await query('SELECT max(sent_at) AS last FROM news_digests');
  const last = rows[0]?.last ? new Date(rows[0].last) : null;
  const ageHours = last ? (now.getTime() - last.getTime()) / 3_600_000 : null;
  if (ageHours !== null && ageHours <= 24) return { ok: true, ageHours: Math.round(ageHours) };

  // نتيجة آخر فحص بتفرّق بين مصدر واقف وفلتر بيرفض كل حاجة.
  let scanLine = '';
  try {
    const scanRow = await query("SELECT value FROM settings WHERE key = 'news_scan'");
    const scan = scanRow.rows[0]?.value ? JSON.parse(scanRow.rows[0].value) : null;
    if (scan) {
      const when = scan.at ? new Date(scan.at).toISOString().slice(11, 16) : '';
      scanLine = `\nآخر فحص (${when} UTC): ${scan.scanned ?? 0} خبر مقروء، ${scan.matching ?? 0} عدّوا الفلتر، ${scan.fresh ?? 0} جداد.`;
    }
  } catch {
    scanLine = '';
  }

  const message = (last
    ? `⚠️ آخر دايجست أخبار كان من ${Math.round(ageHours)} ساعة. الأخبار واقفة — راجع مصدر الـRSS.`
    : '⚠️ مفيش أي دايجست أخبار متسجل خالص.') + scanLine;
  await saveError({
    source: 'news.digest_stale',
    message,
    context: { last_digest: last ? last.toISOString() : null, age_hours: ageHours },
    userId: owner.id,
  }).catch((err) => logger.error('digest stale save failed', err, { source: 'lessons' }));
  try {
    await sendText(owner.chat_id, message);
  } catch (err) {
    logger.error('digest stale alert failed', err, { source: 'lessons' });
  }
  logger.warn('news digest stale', { source: 'lessons', ageHours: ageHours === null ? null : Math.round(ageHours) });
  return { stale: true, ageHours };
}

// بيتنادى من index.js: فحص كل ١٠ دقايق، والتنفيذ مرة واحدة في اليوم بعد ٠٠:٣٠.
export function startLessons() {
  if (timer) return timer;
  const every = 10 * 60 * 1000;
  const run = () => {
    runDailyLessons().catch((err) => logger.error('daily lessons tick failed', err, { source: 'lessons' }));
    checkNewsDigest().catch((err) => logger.error('digest check failed', err, { source: 'lessons' }));
  };
  timer = setInterval(run, every);
  setTimeout(run, 60 * 1000);
  return timer;
}
