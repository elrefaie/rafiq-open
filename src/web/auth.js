// Web auth: scrypt password hashing (not md5 or a raw sha), an HMAC-SHA256 signed
// session cookie, and a single-use setup token. The signing key is generated once
// and stored in the database, so sessions survive a deploy.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { query } from '../db.js';
import { logger } from '../logger.js';

const scrypt = promisify(crypto.scrypt);

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SETUP_TTL_MS = 15 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MINUTES = 15;

export async function hashPassword(password) {
  const value = String(password || '');
  if (value.length < 8) throw new Error('the password must be at least 8 characters');
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(value, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(String(password || ''), salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

let cachedSecret = null;

export async function sessionSecret() {
  if (cachedSecret) return cachedSecret;
  if (process.env.RF_SESSION_SECRET) {
    cachedSecret = process.env.RF_SESSION_SECRET;
    return cachedSecret;
  }
  const { rows } = await query("SELECT value FROM settings WHERE key = 'session_secret'");
  if (rows[0]?.value) {
    cachedSecret = rows[0].value;
    return cachedSecret;
  }
  const generated = crypto.randomBytes(32).toString('base64url');
  await query(
    "INSERT INTO settings (key, value) VALUES ('session_secret', $1) ON CONFLICT (key) DO NOTHING",
    [generated],
  );
  const { rows: again } = await query("SELECT value FROM settings WHERE key = 'session_secret'");
  cachedSecret = again[0]?.value || generated;
  logger.info('session secret generated and stored', { source: 'web.auth' });
  return cachedSecret;
}

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function sign(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

export async function createSession(userId, now = Date.now()) {
  const secret = await sessionSecret();
  const payload = b64url(JSON.stringify({ uid: Number(userId), iat: now, exp: now + SESSION_TTL_MS }));
  return `${payload}.${sign(payload, secret)}`;
}

export async function readSession(token, now = Date.now()) {
  const raw = String(token || '');
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const secret = await sessionSecret();
  const expected = sign(payload, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.uid || !data?.exp || data.exp < now) return null;
    return { userId: Number(data.uid), expiresAt: data.exp };
  } catch {
    return null;
  }
}

export async function setPassword(userId, password) {
  const hash = await hashPassword(password);
  await query(
    `INSERT INTO web_credentials (user_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET password_hash = $2, updated_at = now()`,
    [userId, hash],
  );
  return true;
}

export async function hasPassword(userId) {
  const { rows } = await query('SELECT 1 FROM web_credentials WHERE user_id = $1', [userId]);
  return rows.length > 0;
}

export async function checkPassword(userId, password) {
  const { rows } = await query('SELECT password_hash FROM web_credentials WHERE user_id = $1', [userId]);
  if (!rows[0]) return false;
  return verifyPassword(password, rows[0].password_hash);
}

// Password setup token: the raw bytes go to the user once, and the database stores
// only its hash, so a leaked database gives no usable token.
export async function createSetupToken(userId, now = new Date()) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const expires = new Date(now.getTime() + SETUP_TTL_MS);
  await query(
    'INSERT INTO web_setup_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [userId, hash, expires],
  );
  return { token: raw, expiresAt: expires };
}

export async function consumeSetupToken(raw, now = new Date()) {
  const hash = crypto.createHash('sha256').update(String(raw || '')).digest('hex');
  const { rows } = await query(
    `UPDATE web_setup_tokens SET used_at = now()
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
      RETURNING user_id`,
    [hash, now],
  );
  return rows[0]?.user_id || null;
}

export async function recordAttempt(username, ip = null) {
  await query('INSERT INTO login_attempts (username, ip) VALUES ($1, $2)', [String(username || ''), ip]);
}

export async function tooManyAttempts(username, ip = null) {
  const { rows } = await query(
    `SELECT count(*)::int AS c FROM login_attempts
      WHERE (username = $1 OR ip = $2)
        AND created_at > now() - ($3 || ' minutes')::interval`,
    [String(username || ''), ip, String(ATTEMPT_WINDOW_MINUTES)],
  );
  return (rows[0]?.c || 0) >= MAX_ATTEMPTS;
}

export async function clearAttempts(username) {
  await query('DELETE FROM login_attempts WHERE username = $1', [String(username || '')]);
}

export const SESSION_COOKIE = 'rafiq_session';
export const SESSION_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);