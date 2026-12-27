// The scheduler: it sends due reminders to every user, and builds the daily summary when it is enabled.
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
      if (!row.chat_id) throw new Error('the user is not linked to a Telegram chat');
      await sendText(row.chat_id, `⏰ Reminder: ${row.text}`);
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

// The freelance job watch: every RF_JOBS_CHECK_MINUTES, and it sends to the owner only.
// The state lives in memory, so when the service wakes from sleep it checks straight away.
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

  // Outside the human window we only record and do not send. What was recorded goes out as soon as it opens.
  if (!inHumanWindow(now)) return { ...result, deferred: true };

  // We send from the database, not from the scan result alone: that way a project caught at night
  // is said as soon as there is a suitable time, instead of being recorded and lost.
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

// News: the send check every RF_NEWS_CHECK_MINUTES, and reading the feeds every RF_NEWS_FETCH_MINUTES.
// The split is deliberate: the first send after the window opens should go out quickly, without hitting
// the feeds 6 times an hour.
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

  // Feed reading has its own rhythm: when it is not due yet, the tick only does the cleanup and the send.
  const fetchEveryMs = Math.max(config.news.fetchMinutes, config.news.checkMinutes) * 60_000;
  const shouldFetch = !lastNewsFetch || now.getTime() - lastNewsFetch >= fetchEveryMs;
  let result = { skipped: 'fetch not yet' };
  if (shouldFetch) {
    // The extra feeds are added here (not in config.news.feeds) so they keep working
    // even when RF_NEWS_FEEDS is set in the environment.
    const feeds = [...new Set([...config.news.feeds, ...config.news.extraFeeds])];
    result = await checkNews({ feeds });
    // We record the read time only after a success, so if a feed fails we try again on the next tick.
    lastNewsFetch = now.getTime();
  }

  // The cleanup runs every tick, not only at send time: old items (48 hours) and the ones
  // the new filter now rejects are dropped even when no message is going out.
  // The cleanup is recorded every tick even at zero, so a stop shows in the log rather than in guesswork.
  const expired = await expireOldNews().catch((err) => {
    logger.warn('news expire failed', err, { source: 'scheduler.news' });
    return 0;
  });
  const pruned = await pruneRejectedNews().catch((err) => {
    logger.warn('news prune failed', err, { source: 'scheduler.news' });
    return 0;
  });
  logger.info('news cleanup', { source: 'scheduler.news', expired, pruned, fetched: shouldFetch });

  // Outside the window: the item is recorded and waits.
  if (!inHumanWindow(now)) return { ...result, deferred: true };

  // The news send switch lives in settings (news_send_enabled), not in the code.
  // A missing row means sending is on (as in the tests), and the value '0' stops only the send,
  // while collecting, scanning and cleanup carry on.
  const sendFlag = await query("SELECT value FROM settings WHERE key = 'news_send_enabled'")
    .catch(() => ({ rows: [] }));
  const sendOn = !sendFlag.rows[0] || String(sendFlag.rows[0].value).trim() !== '0';
  if (!sendOn) return { ...result, skipped: 'news send off' };

  // At most one news message every 4 hours.
  const sinceLast = await query(
    'SELECT max(sent_at) AS last FROM news_items WHERE sent_at IS NOT NULL',
  );
  const last = sinceLast.rows[0]?.last ? new Date(sinceLast.rows[0].last) : null;
  if (last && now.getTime() - last.getTime() < 4 * 60 * 60 * 1000) {
    return { ...result, skipped: 'digest cooldown' };
  }

  // At most two news messages a day (Cairo time).
  const todayCount = await query(
    "SELECT count(*)::int AS c FROM news_digests WHERE sent_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo'",
  );
  if ((todayCount.rows[0]?.c || 0) >= 2) return { ...result, skipped: 'daily cap' };

  // Today news: one voice note only, the most important first, with no text message beside it.
  const pending = await unsentNews(12);
  if (!pending.length) return result;

  let note = null;
  try {
    note = await buildNewsVoiceNote(pending);
  } catch (err) {
    logger.warn('news voice failed', err, { source: 'scheduler.news' });
  }

  // The only fallback when the voice fails is text, so the news is not lost. It is not a duplicate because it is not both.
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

// The news voice: we generate it and measure the real length from the file itself; if it goes over the limit
// we drop the least important item and retry, so the voice never passes a minute and a half.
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

    // We record the day before sending so it does not repeat if the send fails
    await query('UPDATE users SET last_summary_day = $2 WHERE id = $1', [user.id, today]);
    try {
      const { summary } = await buildDailySummary(user);
      await sendText(user.chat_id, `📋 Summary of the day\n\n${summary}`);
      sent.push(user.id);
    } catch (err) {
      logger.error('daily summary failed', err, { source: 'scheduler.summary', user_id: user.id });
    }
  }
  return sent.length ? { sent } : { skipped: 'nothing due' };
}

// A daily backup for the owner: sent once a day after the set time.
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

// A stuck tick blocks the whole queue: running stays true so every later tick returns
// busy, and reminders, news and the summary stop entirely. This limit releases the lock after
// 5 minutes, and a time cap on the tick itself stops one stuck step from halting the rest.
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

// A heartbeat in settings every minute: without it we cannot tell whether the scheduler runs at all
// or the app is merely awake. Its failure does not stop the tick.
async function beat(now) {
  if (Date.now() - lastBeatAt < BEAT_EVERY_MS) return;
  lastBeatAt = Date.now();
  await query(
    "INSERT INTO settings (key, value) VALUES ('scheduler_heartbeat', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [now.toISOString()],
  ).catch(() => {});
}

// Daily maintenance: aging out old diagnostic rows so the free database
// does not fill up over time. It runs once every 24 hours, and its time is recorded in settings
// so we can confirm it really ran. Any failure here does not stop the tick.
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
    // The development loop: it measures the improvements that deployed, reverts any that made the state worse,
    // and sends one summary a day instead of a notice per change.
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