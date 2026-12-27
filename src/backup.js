// A daily backup: the important tables are collected into one compressed JSON file and sent to the
// owner on Telegram as a file. It is free, it puts the file outside the hosting platform (whose disk
// is temporary and no good for long storage), and the day is recorded so it does not repeat.
import { gzipSync } from 'node:zlib';
import { query } from './db.js';
import { logger } from './logger.js';

// No secrets here: no tokens and no passwords, just the users' own data.
const TABLES = [
  ['users', 'SELECT id, chat_id, display_name, role, status, invite_code, timezone, created_at, last_seen_at FROM users ORDER BY id'],
  ['notes', 'SELECT id, user_id, title, body, tags, slug, created_at, updated_at FROM notes ORDER BY id'],
  ['reminders', 'SELECT id, user_id, text, due_at, status, attempts, created_at, sent_at FROM reminders ORDER BY id'],
  ['expenses', 'SELECT id, user_id, amount, currency, category, note, spent_at::text AS spent_at, status, created_at, confirmed_at FROM expenses ORDER BY id'],
  ['facts', 'SELECT id, user_id, fact, active, created_at, updated_at FROM facts ORDER BY id'],
  ['summaries', 'SELECT user_id, summary, covered_until, updated_at FROM summaries ORDER BY user_id'],
  ['usage_daily', 'SELECT user_id, day::text AS day, messages, searches, images, videos FROM usage_daily ORDER BY day DESC LIMIT 5000'],
];

export async function buildBackup(now = new Date()) {
  const data = { exported_at: now.toISOString(), version: 1, tables: {} };
  for (const [name, sql] of TABLES) {
    const { rows } = await query(sql);
    data.tables[name] = rows;
  }
  return data;
}

export async function backupFile(now = new Date()) {
  const data = await buildBackup(now);
  const json = JSON.stringify(data);
  const day = now.toISOString().slice(0, 10);
  return {
    buffer: gzipSync(Buffer.from(json, 'utf8')),
    bytes: json.length,
    name: `rafiq-backup-${day}.json.gz`,
    counts: Object.fromEntries(Object.entries(data.tables).map(([k, v]) => [k, v.length])),
  };
}

export async function lastBackupDay() {
  const { rows } = await query('SELECT day::text AS day FROM backups ORDER BY day DESC LIMIT 1');
  return rows[0]?.day || null;
}

export async function recordBackup(day, bytes) {
  await query(
    'INSERT INTO backups (day, bytes) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET bytes = $2',
    [day, bytes],
  );
}

export function logBackupResult(result) {
  logger.info('backup built', { source: 'backup', ...result });
}
