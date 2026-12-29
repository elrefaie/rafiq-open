import { config, missingConfig } from './config.js';
import { close, migrate, query, saveError } from './db.js';
import { logger, setErrorSink } from './logger.js';
import { exportAllNotes } from './notes.js';
import { startScheduler } from './scheduler.js';
import { createServer } from './server.js';
import { setWebhook } from './telegram.js';
import { ensureOwnerFromConfig } from './users.js';
import { startLessons } from './lessons.js';

async function main() {
  setErrorSink(saveError);

  const missing = missingConfig();
  if (missing.length) {
    logger.error('missing environment variables', new Error(missing.join(', ')), {
      source: 'startup',
    });
    process.exit(1);
  }

  await migrate();
  // Runtime speech self-check: stored in settings and shown to the owner in /web/admin.
  import('./tts.js')
    .then(({ ttsSelfTest }) => ttsSelfTest())
    .then((result) =>
      query(
        "INSERT INTO settings (key, value) VALUES ('tts_selftest', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [JSON.stringify(result)],
      ),
    )
    .catch((err) => logger.warn('tts self test failed to run', err, { source: 'index' }));

  // A fixed username for the owner on the login page, so they can sign in more than one way.
  if (config.ownerUsername) {
    await query(
      "UPDATE users SET web_username = $1 WHERE role = 'owner' AND (web_username IS NULL OR web_username = '')",
      [config.ownerUsername],
    ).catch((err) => logger.warn('failed to set owner web username', err, { source: 'index' }));
  }
  await ensureOwnerFromConfig();
  await exportAllNotes();

  // Meetings: finish any transcription that was running before the restart.
  import('./meetings.js')
    .then(({ resumeOnBoot }) => resumeOnBoot())
    .catch((err) => logger.warn('meetings resume failed', err, { source: 'index' }));

  // The webhook registration repeats on every start. If the network was still coming up, it is
  // retried instead of the bot staying silent without anyone noticing.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await setWebhook();
      break;
    } catch (err) {
      logger.error('could not set the telegram webhook', err, { source: 'startup', attempt });
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }

  const server = createServer();
  server.listen(config.port, config.host, () => {
    logger.info('rafiq up', {
      port: config.port,
      host: config.host,
      provider: config.llm.provider,
      timezone: config.timezone,
      public_url: config.publicUrl || null,
    });
  });

  startScheduler();
  // Daily self-review: go over the day's errors and write lessons (once, after 00:30).
  startLessons();

  const shutdown = async (signal) => {
    logger.info('shutting down', { signal });
    server.close();
    try {
      await close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error('unhandledRejection', err, { source: 'process' }));
  process.on('uncaughtException', (err) => logger.error('uncaughtException', err, { source: 'process' }));
}

main().catch((err) => {
  logger.error('startup failed', err, { source: 'startup' });
  process.exit(1);
});
