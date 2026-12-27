import { query } from '../db.js';
import { logger } from '../logger.js';
import { decryptSecret, encryptSecret, vaultReady } from './crypto.js';
import { scrubKnown, scrubText } from './scrub.js';

let schemaReady = null;

async function ensureSchema() {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    await query(`CREATE TABLE IF NOT EXISTS vault_entries (
      id serial PRIMARY KEY,
      user_id integer NOT NULL,
      site text NOT NULL,
      username text NOT NULL DEFAULT '',
      secret_ct text NOT NULL,
      secret_iv text NOT NULL,
      secret_tag text NOT NULL,
      notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      use_count integer NOT NULL DEFAULT 0
    )`);
    await query('CREATE UNIQUE INDEX IF NOT EXISTS vault_entries_key ON vault_entries (user_id, lower(site), lower(username))');
    await query(`CREATE TABLE IF NOT EXISTS vault_usage (
      id serial PRIMARY KEY,
      entry_id integer,
      user_id integer NOT NULL,
      site text NOT NULL,
      ok boolean NOT NULL,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    return true;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

// example.com / https://apps.example.com/ords/apex -> apps.example.com
export function normalizeSite(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  let host = raw;
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname;
  } catch {
    host = raw.split('/')[0];
  }
  return host.replace(/^www\./, '').replace(/[^a-z0-9.\-]/g, '');
}

function aadFor(row) {
  return `${row.user_id}:${row.site}`;
}

export async function saveEntry({ userId, site, username = '', secret, notes = null }) {
  await ensureSchema();
  if (!vaultReady()) throw new Error('vault_locked');
  const normalized = normalizeSite(site);
  const { ct, iv, tag } = encryptSecret(secret, `${userId}:${normalized}`);
  const { rows } = await query(
    `INSERT INTO vault_entries (user_id, site, username, secret_ct, secret_iv, secret_tag, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (user_id, lower(site), lower(username))
     DO UPDATE SET secret_ct = EXCLUDED.secret_ct, secret_iv = EXCLUDED.secret_iv,
                   secret_tag = EXCLUDED.secret_tag, notes = COALESCE(EXCLUDED.notes, vault_entries.notes)
     RETURNING id, site, username, created_at, last_used_at, use_count`,
    [userId, normalized, username, ct, iv, tag, notes],
  );
  return rows[0];
}

export async function listEntries(userId) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT id, site, username, notes, created_at, last_used_at, use_count
       FROM vault_entries WHERE user_id = $1 ORDER BY COALESCE(last_used_at, created_at) DESC LIMIT 100`,
    [userId],
  );
  return rows;
}

export async function findEntry(userId, site) {
  await ensureSchema();
  const normalized = normalizeSite(site);
  const { rows } = await query(
    `SELECT id, user_id, site, username, notes, secret_ct, secret_iv, secret_tag, last_used_at, use_count
       FROM vault_entries WHERE user_id = $1 AND lower(site) = lower($2) ORDER BY id DESC LIMIT 1`,
    [userId, normalized],
  );
  return rows[0] || null;
}

export async function entrySecret(row) {
  return decryptSecret(row, aadFor(row));
}

export async function logUsage({ entryId, userId, site, ok, reason = null }) {
  await ensureSchema();
  await query('INSERT INTO vault_usage (entry_id, user_id, site, ok, reason) VALUES ($1,$2,$3,$4,$5)', [
    entryId || null,
    userId,
    normalizeSite(site),
    !!ok,
    reason ? String(reason).slice(0, 300) : null,
  ]);
  if (entryId && ok) {
    await query('UPDATE vault_entries SET last_used_at = now(), use_count = use_count + 1 WHERE id = $1', [entryId]);
  }
}

const secretCache = new Map();

async function knownSecrets(userId) {
  const hit = secretCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.values;
  const values = [];
  try {
    await ensureSchema();
    const { rows } = await query(
      'SELECT user_id, site, secret_ct, secret_iv, secret_tag FROM vault_entries WHERE user_id = $1 LIMIT 200',
      [userId],
    );
    for (const row of rows) {
      try {
        const value = decryptSecret(row, aadFor(row));
        if (value && value.length >= 4) values.push(value);
      } catch (err) {
        logger.error('vault decrypt failed', err, { source: 'vault.store', site: row.site });
      }
    }
  } catch (err) {
    logger.error('vault list for scrub failed', err, { source: 'vault.store' });
  }
  secretCache.set(userId, { at: Date.now(), values });
  return values;
}

export function clearSecretCache(userId) {
  if (userId) secretCache.delete(userId);
  else secretCache.clear();
}

// Called from db.query on any INSERT into messages: removes the password from the message text
// before it is stored, whether it looks like a credential handover or a known secret in the vault.
export async function scrubMessageParams(params) {
  if (!Array.isArray(params) || params.length < 3) return params;
  const userId = Number(params[0]);
  const content = params[2];
  if (!Number.isFinite(userId) || typeof content !== 'string') return params;
  let cleaned = scrubText(content);
  try {
    cleaned = scrubKnown(cleaned, await knownSecrets(userId));
  } catch {
    // If the vault is locked, the pattern-based scrub still runs.
  }
  if (cleaned === content) return params;
  const next = [...params];
  next[2] = cleaned;
  return next;
}
