import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => logger.error('postgres pool error', err, { source: 'db.pool' }));

export async function query(text, params = []) {
  try {
    let finalParams = params;
    // Any message stored in messages is scrubbed of passwords before saving (Rafiq's vault).
    if (Array.isArray(params) && params.length >= 3 && /insert\s+into\s+messages/i.test(String(text))) {
      try {
        const { scrubMessageParams } = await import('./vault/store.js');
        finalParams = await scrubMessageParams(params);
      } catch (err) {
        logger.error('message scrub failed', err, { source: 'db.query' });
      }
    }
    return await pool.query(text, finalParams);
  } catch (err) {
    logger.error('query failed', err, { source: 'db.query', sql: String(text).slice(0, 300) });
    throw err;
  }
}

// Runs on every start. Every table is IF NOT EXISTS, so repeating it is safe.
export async function migrate() {
  const schema = await fs.readFile(path.join(here, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
  logger.info('schema ready');
}

export async function saveError({ source, message, stack, context, userId = null }) {
  await pool.query(
    'INSERT INTO error_log (source, message, stack, context, user_id) VALUES ($1,$2,$3,$4,$5)',
    [
      String(source || 'unknown').slice(0, 200),
      String(message || '').slice(0, 2000),
      stack ? String(stack).slice(0, 8000) : null,
      context ? JSON.parse(JSON.stringify(context)) : null,
      userId || null,
    ],
  );
}

export async function healthSnapshot() {
  const started = Date.now();
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM users)         AS users,
      (SELECT count(*)::int FROM messages)      AS messages,
      (SELECT count(*)::int FROM notes)         AS notes,
      (SELECT count(*)::int FROM reminders WHERE status = 'pending') AS pending_reminders,
      (SELECT count(*)::int FROM error_log WHERE created_at > now() - interval '24 hours') AS errors_24h,
      (SELECT count(*)::int FROM job_posts)     AS job_posts,
      (SELECT count(*)::int FROM news_items)    AS news_items
  `);
  return { db_ok: true, latency_ms: Date.now() - started, counts: rows[0] };
}

export async function recentErrors(limit = 20) {
  const { rows } = await pool.query(
    'SELECT id, source, message, created_at FROM error_log ORDER BY id DESC LIMIT $1',
    [Math.min(Number(limit) || 20, 100)],
  );
  return rows;
}

export async function close() {
  await pool.end();
}
