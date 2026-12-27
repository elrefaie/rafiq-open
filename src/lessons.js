// Daily self-improvement: one pass a day reviews the real errors of the day
// (failed tools, dropped requests, and replies that claimed completion without a successful tool),
// and turns them into practical lessons stored as rules in the facts table so they are injected into the prompt
// right away without touching any code file.
import crypto from 'node:crypto';
import { config } from './config.js';
import { query, saveError } from './db.js';
import { logger } from './logger.js';
import { complete } from './llm/index.js';
import { sendText } from './telegram.js';
import { dayKey, partsInTz } from './time.js';

const RUN_AT_MINUTES = 30; // 00:30 in the local time of the account owner
const MAX_LESSONS = 12;
const LESSON_PREFIX = 'Lesson:';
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
        AND (content LIKE '%done%' OR content LIKE '%did%' OR content LIKE '%fixed%' OR content LIKE '%sent%' OR content LIKE '%finished%')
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
    // If there is no unique constraint on facts, we insert normally.
    await query('INSERT INTO facts (user_id, fact, active) VALUES ($1,$2,true)', [userId, fact]);
  });
  return true;
}

// Only the last MAX_LESSONS lessons stay active; the rest are dropped from the prompt (they stay in lessons as a record).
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

// Failed-attempt counter for the current day. It resets as soon as the day changes.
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
    'These are the errors of today from the Rafiq logs (Rafiq is a personal assistant).',
    `Server errors (${day.errors.length}):`,
    day.errors.map((row) => `- [${row.source}] ${row.message}`).join('\n') || '- none',
    `Tools that returned a failure (${day.toolErrors.length}):`,
    day.toolErrors.map((row) => `- ${row.tool_name}: ${row.content}`).join('\n') || '- none',
    `Successful tool calls: ${day.okTools}`,
    `Replies that claimed completion (${day.claims.length}):`,
    day.claims.map((row) => `- ${row.content}`).join('\n') || '- none',
    '',
    'Write 3 to 5 short practical lessons in English, each one a single rule that stops the mistake from repeating (not a general description).',
    'Return a JSON array of strings only, with no other text. Example: ["Before I say a link works, I check it with a real request and report the status code."]',
  ].join('\n');

  let raw = '';
  try {
    const res = await complete({
      system: 'You review one day of errors in a personal assistant and produce practical rules. Your reply is a JSON array of strings only.',
      messages: [{ role: 'user', content: prompt }],
    });
    raw = String(res?.text || res?.content || '');
  } catch (err) {
    // A model failure must not keep repeating every 10 minutes unnoticed: we count
    // the attempts, and after 3 we stop for the day and write the error to error_log once.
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
    `🧠 Review of today: ${total} errors and ${day.claims.length} replies that need review.`,
    saved.length ? `Wrote ${saved.length} new lessons:` : 'No new lesson was saved (the lessons were duplicates).',
    ...saved.map((lesson) => `• ${lesson}`),
  ];
  if (pruned) lines.push(`(Removed ${pruned} old lessons from the prompt; they are still in the record.)`);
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

// A simple daily check: the latest news digest must be newer than 24 hours.
// The three silent days (a dead RSS source) must not happen again unnoticed.
const DIGEST_CHECK_AT = 9 * 60; // 09:00 local time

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

  // The last scan result tells a dead source apart from a filter that rejects everything.
  let scanLine = '';
  try {
    const scanRow = await query("SELECT value FROM settings WHERE key = 'news_scan'");
    const scan = scanRow.rows[0]?.value ? JSON.parse(scanRow.rows[0].value) : null;
    if (scan) {
      const when = scan.at ? new Date(scan.at).toISOString().slice(11, 16) : '';
      scanLine = `\nLast scan (${when} UTC): ${scan.scanned ?? 0} items read, ${scan.matching ?? 0} passed the filter, ${scan.fresh ?? 0} new.`;
    }
  } catch {
    scanLine = '';
  }

  const message = (last
    ? `⚠️ The last news digest was ${Math.round(ageHours)} hours ago. News is stuck - check the RSS source.`
    : '⚠️ No news digest has ever been recorded.') + scanLine;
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

// Called from index.js: checks every 10 minutes, runs once a day after 00:30.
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
