// السكجولر: بيبعت التذكيرات المستحقة لكل مستخدم، وبايعمل الملخص اليومي لو مفعّل.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { sendAudio, sendDocument, sendText, sendVoice } from './telegram.js';
import { buildDailySummary } from './summary.js';
import { activeUsers } from './users.js';
import { checkJobs, expireOldJobs, formatJob, markJobsSent, unsentJobs } from './jobs.js';
import {
  checkNews, expireOldNews, formatNewsDigest, markNewsSent, newsVoiceScript, pruneRejectedNews,
  rankNews, unsentNews,
  VOICE_ITEMS_MAX, VOICE_SECONDS_MAX,
} from './news.js';
import { inHumanWindow } from './quiet.js';
import { buildVoiceNote } from './tts.js';
import { backupFile, lastBackupDay, recordBackup } from './backup.js';
import { tickSelfEdits } from './selfedit.js';
import { dailyDigest, tickCycle, tickImprovements } from './improve.js';
import { dayKey, partsInTz } from './time.js';
import { isStaleLock, withTimeout } from './tickguard.js';

export async function tickReminders(now = new Date()) {
  const { rows } = await query(
    `WITH due AS (
       SELECT id FROM reminders
        WHERE status = 'pending' AND due_at <= $1
        ORDER BY due_at
        LIMIT 10
        FOR UPDATE SKIP LOCKED
     )
     UPDATE reminders r SET status = 'sending', attempts = r.attempts + 1
       FROM due WHERE r.id = due.id
     RETURNING r.id, r.user_id, r.text, r.due_at, r.attempts,
               (SELECT chat_id FROM users u WHERE u.id = r.user_id) AS chat_id,
               (SELECT timezone FROM users u WHERE u.id = r.user_id) AS timezone`,
    [now],
  );

  const sent = [];
  for (const row of rows) {
    try {
      if (!row.chat_id) throw new Error('المستخدم مش مربوط بشات تليجرام');
      await sendText(row.chat_id, `⏰ تذكير: ${row.text}`);
      await query("UPDATE reminders SET status = 'sent', sent_at = now() WHERE id = $1", [row.id]);
      sent.push(row.id);
    } catch (err) {
      const nextStatus = row.attempts >= 3 ? 'failed' : 'pending';
      await query('UPDATE reminders SET status = $2 WHERE id = $1', [row.id, nextStatus]);
      logger.error('failed to send reminder', err, {
        source: 'scheduler.reminders',
        reminder_id: row.id,
        user_id: row.user_id,
        next_status: nextStatus,
      });
    }
  }
  return { claimed: rows.length, sent };
}

// مراقبة مشاريع مستقل: كل RF_JOBS_CHECK_MINUTES، وبيبعت للمالك بس.
// الحالة في الميموري، فلو الخدمة صحيت من السكون بيفحص على طول.
let lastJobsCheck = 0;

export async function tickJobs(now = new Date()) {
  const everyMs = Math.max(config.jobs.checkMinutes, 5) * 60_000;
  if (lastJobsCheck && now.getTime() - lastJobsCheck < everyMs) return { skipped: 'not yet' };
  lastJobsCheck = now.getTime();

  const { rows } = await query(
    "SELECT chat_id FROM users WHERE role = 'owner' AND status = 'active' LIMIT 1",
  );
  const chatId = rows[0]?.chat_id;
  if (!chatId) return { skipped: 'no owner chat' };

  const result = await checkJobs();

  // برّه النافذة الإنسانية بنسجّل بس ومش بنبعت. اللي اتسجل بيتبعت أول ما تفتح.
  if (!inHumanWindow(now)) return { ...result, deferred: true };

  // بنبعت من الداتا مش من نتيجة الفحص بس: كده المشروع اللي اتلقط بالليل
  // بيتقال أول ما يبقى فيه وقت مناسب، بدل ما يتسجل ويضيع.
  await expireOldJobs().catch((err) => {
    logger.warn('expire old jobs failed', { source: 'scheduler.jobs', error: String(err.message || err).slice(0, 120) });
  });
  const pending = await unsentJobs({ limit: 3 });
  const sent = [];
  for (const job of pending) {
    try {
      await sendText(chatId, formatJob(job));
      sent.push(job.id);
    } catch (err) {
      logger.error('failed to send job post', err, { source: 'scheduler.jobs', link: job.link });
    }
  }
  if (sent.length) await markJobsSent(sent);
  return { ...result, sent: sent.length };
}

// الأخبار: فحص الإرسال كل RF_NEWS_CHECK_MINUTES، وقراءة المصادر كل RF_NEWS_FETCH_MINUTES.
// الفصل مقصود: عايزين أول إرسال بعد بداية النافذة يطلع بسرعة، من غير ما نضرب
// المصادر 6 مرات في الساعة.
let lastNewsCheck = 0;
let lastNewsFetch = 0;

export async function tickNews(now = new Date()) {
  const everyMs = Math.max(config.news.checkMinutes, 10) * 60_000;
  if (lastNewsCheck && now.getTime() - lastNewsCheck < everyMs) return { skipped: 'not yet' };
  lastNewsCheck = now.getTime();

  const { rows } = await query(
    "SELECT chat_id FROM users WHERE role = 'owner' AND status = 'active' LIMIT 1",
  );
  const chatId = rows[0]?.chat_id;
  if (!chatId) return { skipped: 'no owner chat' };

  // قراءة المصادر ليها إيقاعها: لو لسه بدري، التيك بينفّذ التنضيف والإرسال بس.
  const fetchEveryMs = Math.max(config.news.fetchMinutes, config.news.checkMinutes) * 60_000;
  const shouldFetch = !lastNewsFetch || now.getTime() - lastNewsFetch >= fetchEveryMs;
  let result = { skipped: 'fetch not yet' };
  if (shouldFetch) {
    // المصادر الإضافية بتتضاف هنا (مش في config.news.feeds) عشان تفضل شغالة
    // حتى لو RF_NEWS_FEEDS متظبطة في البيئة.
    const feeds = [...new Set([...config.news.feeds, ...config.news.extraFeeds])];
    result = await checkNews({ feeds });
    // بنسجّل وقت القراءة بعد النجاح بس، عشان لو المصدر وقع نجرّب تاني في التيك الجاي.
    lastNewsFetch = now.getTime();
  }

  // التنضيف بيحصل كل تكة، مش بس وقت الإرسال: الأخبار القديمة (٤٨ ساعة) واللي
  // بقى مرفوض بالفلتر الجديد بتتشال حتى لو مفيش رسالة هتتبعت دلوقتي.
  // التنضيف بيتسجل كل تكة حتى لو صفر، عشان لو وقف نعرف من اللوج مش من التخمين.
  const expired = await expireOldNews().catch((err) => {
    logger.warn('news expire failed', err, { source: 'scheduler.news' });
    return 0;
  });
  const pruned = await pruneRejectedNews().catch((err) => {
    logger.warn('news prune failed', err, { source: 'scheduler.news' });
    return 0;
  });
  logger.info('news cleanup', { source: 'scheduler.news', expired, pruned, fetched: shouldFetch });

  // برّه النافذة: الخبر بيتسجل وبيستنى.
  if (!inHumanWindow(now)) return { ...result, deferred: true };

  // مفتاح إرسال ملخص الأخبار: في settings (news_send_enabled)، مش في الكود.
  // غياب الصف = الإرسال شغال (زي التستات)، والقيمة '0' بتوقف الإرسال بس،
  // والجمع والفحص والتنضيف بيكملوا عادي.
  const sendFlag = await query("SELECT value FROM settings WHERE key = 'news_send_enabled'")
    .catch(() => ({ rows: [] }));
  const sendOn = !sendFlag.rows[0] || String(sendFlag.rows[0].value).trim() !== '0';
  if (!sendOn) return { ...result, skipped: 'news send off' };

  // رسالة أخبار واحدة كل ٤ ساعات بالكتير.
  const sinceLast = await query(
    'SELECT max(sent_at) AS last FROM news_items WHERE sent_at IS NOT NULL',
  );
  const last = sinceLast.rows[0]?.last ? new Date(sinceLast.rows[0].last) : null;
  if (last && now.getTime() - last.getTime() < 4 * 60 * 60 * 1000) {
    return { ...result, skipped: 'digest cooldown' };
  }

  // حد أقصى رسالتين أخبار في اليوم (بتوقيت القاهرة).
  const todayCount = await query(
    "SELECT count(*)::int AS c FROM news_digests WHERE sent_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo'",
  );
  if ((todayCount.rows[0]?.c || 0) >= 2) return { ...result, skipped: 'daily cap' };

  // أخبار اليوم: صوت واحد بس، أهم الأخبار الأول، من غير رسالة نصية معاه.
  const pending = await unsentNews(12);
  if (!pending.length) return result;

  let note = null;
  try {
    note = await buildNewsVoiceNote(pending);
  } catch (err) {
    logger.warn('news voice failed', err, { source: 'scheduler.news' });
  }

  // البديل الوحيد لو الصوت فشل: النص، عشان الخبر ما يضيعش. مش تكرار لأنه مش الاتنين.
  if (!note) {
    try {
      const first = pending.slice(0, 3);
      await sendText(chatId, formatNewsDigest(first));
      await markNewsSent(first.map((row) => row.id));
      await query('INSERT INTO news_digests (items) VALUES ($1)', [first.length]);
    } catch (err) {
      logger.error('failed to send news digest', err, { source: 'scheduler.news' });
    }
    return result;
  }

  try {
    const duration = Math.max(1, Math.round(note.seconds || 0));
    if (note.kind === 'voice') await sendVoice(chatId, note.buffer, { duration });
    else await sendAudio(chatId, note.buffer, { duration });
    await markNewsSent(note.items.map((row) => row.id));
    await query('INSERT INTO news_digests (items) VALUES ($1)', [note.items.length]);
    logger.info('news voice sent', {
      source: 'scheduler.news', items: note.items.length, seconds: note.seconds, kind: note.kind,
    });
  } catch (err) {
    logger.error('failed to send news voice', err, { source: 'scheduler.news' });
  }
  return result;
}

// فويس الأخبار: بنولّد، وبنقيس الطول الحقيقي من الملف نفسه؛ لو زاد عن الحد
// بنشيل أقل خبر أهمية ونعيد، فالفويس ما يعديش دقيقة ونص أبدًا.
export async function buildNewsVoiceNote(items, synth = buildVoiceNote) {
  let picked = rankNews(items).slice(0, VOICE_ITEMS_MAX);
  while (picked.length) {
    const script = newsVoiceScript(picked);
    if (!script) return null;
    const note = await synth(script);
    const seconds = Number(note?.seconds) || 0;
    if (seconds <= VOICE_SECONDS_MAX || picked.length === 1) {
      return { ...note, script, items: picked };
    }
    picked = picked.slice(0, -1);
  }
  return null;
}

export async function tickDailySummary(now = new Date()) {
  if (!config.dailySummaryAt) return { skipped: 'disabled' };
  const match = config.dailySummaryAt.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    logger.warn('RF_DAILY_SUMMARY_AT is not HH:MM, ignoring', {
      source: 'scheduler.summary',
      value: config.dailySummaryAt,
    });
    return { skipped: 'bad format' };
  }
  const target = Number(match[1]) * 60 + Number(match[2]);

  const users = await activeUsers();
  const sent = [];
  for (const user of users) {
    const tz = user.timezone || config.timezone;
    const p = partsInTz(now, tz);
    if (p.hour * 60 + p.minute < target) continue;

    const today = dayKey(now, tz);
    if (user.last_summary_day === today) continue;

    // بنسجل اليوم قبل الإرسال عشان مايتكررش لو الإرسال فشل
    await query('UPDATE users SET last_summary_day = $2 WHERE id = $1', [user.id, today]);
    try {
      const { summary } = await buildDailySummary(user);
      await sendText(user.chat_id, `📋 ملخص اليوم\n\n${summary}`);
      sent.push(user.id);
    } catch (err) {
      logger.error('daily summary failed', err, { source: 'scheduler.summary', user_id: user.id });
    }
  }
  return sent.length ? { sent } : { skipped: 'nothing due' };
}

// نسخة احتياطية يومية للمالك: بتتبعت مرة واحدة في اليوم بعد الوقت المحدد.
export async function tickBackup(now = new Date()) {
  const at = config.backupAt;
  if (!at) return { skipped: 'disabled' };
  const match = at.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { skipped: 'bad format' };

  const parts = partsInTz(now, config.timezone);
  const minutesNow = parts.hour * 60 + parts.minute;
  if (minutesNow < Number(match[1]) * 60 + Number(match[2])) return { skipped: 'not yet' };

  const today = dayKey(now, config.timezone);
  if ((await lastBackupDay()) === today) return { skipped: 'already today' };

  const { rows } = await query(
    "SELECT chat_id FROM users WHERE role = 'owner' AND status = 'active' LIMIT 1",
  );
  const chatId = rows[0]?.chat_id;
  if (!chatId) return { skipped: 'no owner chat' };

  try {
    const file = await backupFile(now);
    await sendDocument(chatId, file.buffer, file.name);
    await recordBackup(today, file.bytes);
    logger.info('daily backup sent', { source: 'scheduler.backup', bytes: file.bytes, counts: file.counts });
    return { sent: true, bytes: file.bytes, counts: file.counts };
  } catch (err) {
    logger.error('daily backup failed', err, { source: 'scheduler.backup' });
    return { skipped: 'error' };
  }
}

let timer = null;
let running = false;
let runningSince = 0;
let currentStep = '';
let lastBeatAt = 0;

// التيك المعلّق بيسدّ الطابور كله: running بيفضل true فكل التيكات بعده بترجع
// "busy"، والتذكيرات والخبر والملخص مابيشتغلوش خالص. الحد ده بيحرر القفل بعد
// ٥ دقايق، وسقف زمن للتيك نفسه بيخلي خطوة معلّقة ماتوقفش الباقي.
const STALE_LOCK_MS = 5 * 60 * 1000;
const TICK_TIMEOUT_MS = 3 * 60 * 1000;
const BEAT_EVERY_MS = 60 * 1000;

export async function tickOnce(now = new Date()) {
  if (running && !isStaleLock(runningSince, Date.now(), STALE_LOCK_MS)) return { skipped: 'busy' };
  if (running) {
    logger.warn('scheduler: stale tick lock released', {
      source: 'scheduler', since: new Date(runningSince).toISOString(), step: currentStep,
    });
  }
  running = true;
  runningSince = Date.now();
  try {
    const out = await withTimeout(() => runTick(now), TICK_TIMEOUT_MS);
    if (out.timedOut) {
      logger.error(
        'scheduler: tick timed out',
        new Error(`tick exceeded ${TICK_TIMEOUT_MS}ms at step ${currentStep || 'unknown'}`),
        { source: 'scheduler', step: currentStep || 'unknown' },
      );
      return { skipped: 'timeout', step: currentStep || 'unknown' };
    }
    if (out.error) throw out.error;
    return out.value;
  } finally {
    running = false;
  }
}

// نبضة في settings كل دقيقة: من غيرها مش بنعرف إذا كان السكيچولر شغال أصلًا
// ولا التطبيق صاحي وبس. فشلها مش بيوقف التيك.
async function beat(now) {
  if (Date.now() - lastBeatAt < BEAT_EVERY_MS) return;
  lastBeatAt = Date.now();
  await query(
    "INSERT INTO settings (key, value) VALUES ('scheduler_heartbeat', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [now.toISOString()],
  ).catch(() => {});
}

// صيانة يومية: تقصير عمر سجلات التشخيص القديمة عشان قاعدة البيانات المجانية
// ماتمتليش مع الوقت. بتشتغل مرة كل ٢٤ ساعة، والوقت بتاعها بيتسجل في settings
// عشان نقدر نتأكد إنها اشتغلت فعلاً. أي فشل هنا مابيوقفش التيك.
const HOUSEKEEPING_EVERY_MS = 24 * 60 * 60 * 1000;

export async function tickHousekeeping(now = new Date()) {
  const { rows } = await query("SELECT value FROM settings WHERE key = 'housekeeping_at'")
    .catch(() => ({ rows: [] }));
  const last = rows[0] && rows[0].value ? Date.parse(rows[0].value) : 0;
  if (Number.isFinite(last) && now.getTime() - last < HOUSEKEEPING_EVERY_MS) return { skipped: 'recent' };
  const daysAgo = (n) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
  const providerEvents = await query('DELETE FROM provider_events WHERE created_at < $1', [daysAgo(30)])
    .catch(() => null);
  const errors = await query('DELETE FROM error_log WHERE created_at < $1', [daysAgo(90)])
    .catch(() => null);
  const out = { provider_events: providerEvents ? providerEvents.rowCount : null, error_log: errors ? errors.rowCount : null };
  await query(
    "INSERT INTO settings (key, value) VALUES ('housekeeping_at', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [now.toISOString()],
  ).catch(() => {});
  logger.info('housekeeping', { source: 'scheduler.housekeeping', ...out });
  return out;
}

async function runTick(now) {
  {
    await beat(now);
    currentStep = 'reminders';
    const reminders = await tickReminders(now); const automations = await import('./automations.js').then((m) => m.tickAutomations(now)).catch((err) => { logger.error('automations tick failed', err, { source: 'scheduler.automations' }); return { skipped: 'error' }; });
    currentStep = 'summary';
    const summary = await tickDailySummary(now);
    currentStep = 'jobs';
    const jobs = await tickJobs(now).catch((err) => {
      logger.error('jobs tick failed', err, { source: 'scheduler.jobs' });
      return { skipped: 'error' };
    });
    currentStep = 'news';
    const news = await tickNews(now).catch((err) => {
      logger.error('news tick failed', err, { source: 'scheduler.news' });
      return { skipped: 'error' };
    });
    currentStep = 'backup';
    const backup = await tickBackup(now).catch((err) => {
      logger.error('backup tick failed', err, { source: 'scheduler.backup' });
      return { skipped: 'error' };
    });
    currentStep = 'selfEdits';
    const selfEdits = await tickSelfEdits(now).catch((err) => {
      logger.error('self edits tick failed', err, { source: 'scheduler.selfedit' });
      return { skipped: 'error' };
    });
    // حلقة التطوير: تقيس التحسينات اللي اتنشرت، وترجّع أي واحد دهور الحالة،
    // وبتبعت ملخص واحد في اليوم بدل إشعار لكل تعديل.
    currentStep = 'cycle';
    const cycle = await tickCycle(now).catch((err) => {
      logger.error('improvement cycle failed', err, { source: 'scheduler.improve' });
      return { skipped: 'error' };
    });
    currentStep = 'improvements';
    const improvements = await tickImprovements(now).catch((err) => {
      logger.error('improvements tick failed', err, { source: 'scheduler.improve' });
      return { skipped: 'error' };
    });
    currentStep = 'housekeeping';
    const housekeeping = await tickHousekeeping(now).catch((err) => {
      logger.error('housekeeping tick failed', err, { source: 'scheduler.housekeeping' });
      return { skipped: 'error' };
    });
    currentStep = 'digest';
    const digest = await dailyDigest(now).catch((err) => {
      logger.error('improvement digest failed', err, { source: 'scheduler.improve' });
      return { skipped: 'error' };
    });
    return { reminders, summary, jobs, news, backup, selfEdits, cycle, improvements, housekeeping, digest };
  }
}

export function startScheduler() {
  if (timer) return timer;
  const every = Math.max(config.schedulerIntervalSeconds, 10) * 1000;
  timer = setInterval(() => {
    tickOnce().catch((err) => logger.error('scheduler tick failed', err, { source: 'scheduler' }));
  }, every);
  timer.unref?.();
  logger.info('scheduler started', { every_seconds: every / 1000 });
  return timer;
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}