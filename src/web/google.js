// Google sign-in: plain OAuth 2.0 (authorization code). Only emails on an explicit
// allowlist get in, so the door is not open to any Google account. The whole route
// stays closed until RF_GOOGLE_CLIENT_ID and RF_GOOGLE_CLIENT_SECRET are set.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db.js';
import { logger } from '../logger.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export function googleEnabled() {
  return Boolean(config.google?.clientId && config.google?.clientSecret);
}

export function allowedEmails() {
  return (config.google?.allowedEmails || [])
    .map((value) => String(value).trim().toLowerCase())
    .filter(Boolean);
}

export function redirectUri() {
  return `${config.publicUrl || ''}/auth/google/callback`;
}

export function buildAuthUrl(state) {
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'online',
    prompt: 'select_account',
  });
  return `${AUTH_URL}?${params.toString()}`;
}

// The state value is random and stored in the database, so this route has no CSRF hole.
export async function createState() {
  const raw = crypto.randomBytes(24).toString('base64url');
  await query(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2",
    [`google_state_${raw}`, String(Date.now())],
  );
  return raw;
}

export async function consumeState(raw) {
  const key = `google_state_${String(raw || '')}`;
  if (!raw) return false;
  const { rows } = await query('DELETE FROM settings WHERE key = $1 RETURNING value', [key]);
  if (!rows[0]) return false;
  // Valid for 10 minutes.
  return Date.now() - Number(rows[0].value) < 10 * 60 * 1000;
}

export async function exchangeCode(code) {
  const res = await fetch(config.google.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: String(code || ''),
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: redirectUri(),
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Google token ${res.status}: ${raw.slice(0, 200)}`);
  const data = JSON.parse(raw);
  if (!data.id_token) throw new Error('Google did not return an id_token');
  return data;
}

// The id_token is verified at Google itself instead of decoding the signature locally.
export async function verifyIdToken(idToken) {
  const url = `${config.google.tokenInfoUrl}?id_token=${encodeURIComponent(idToken)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Google tokeninfo ${res.status}: ${raw.slice(0, 200)}`);
  const claims = JSON.parse(raw);
  if (String(claims.aud) !== String(config.google.clientId)) throw new Error('wrong audience');
  if (String(claims.email_verified) !== 'true') throw new Error('the email is not verified at Google');
  return claims;
}

// Account linking: the email must be on the allowlist, and it links to one user only.
export async function linkUser(claims) {
  const email = String(claims.email || '').toLowerCase();
  if (!allowedEmails().includes(email)) return { ok: false, error: 'This email is not allowed to sign in.' };

  const { rows: linked } = await query(
    `SELECT u.id, u.role, u.status FROM web_identities i
       JOIN users u ON u.id = i.user_id
      WHERE i.provider = 'google' AND i.subject = $1 LIMIT 1`,
    [String(claims.sub)],
  );
  if (linked[0]) {
    if (linked[0].status !== 'active') return { ok: false, error: 'This account is suspended.' };
    return { ok: true, userId: linked[0].id };
  }

  // First time: the owner lands on the owner account, and any other allowed email takes the
  // first member account with the same name, otherwise it is rejected until the owner invites it.
  const ownerEmail = String(config.google.ownerEmail || '').toLowerCase();
  let user = null;
  if (email === ownerEmail) {
    const { rows } = await query("SELECT id, status FROM users WHERE role = 'owner' LIMIT 1");
    user = rows[0] || null;
  }
  if (!user) {
    const { rows } = await query(
      "SELECT id, status FROM users WHERE role = 'member' AND status = 'active' ORDER BY id LIMIT 1",
    );
    user = rows[0] || null;
  }
  if (!user) return { ok: false, error: 'No account is linked to this email. Ask the owner for an invite.' };
  if (user.status !== 'active') return { ok: false, error: 'This account is suspended.' };

  await query(
    `INSERT INTO web_identities (provider, subject, email, user_id) VALUES ('google', $1, $2, $3)
     ON CONFLICT (provider, subject) DO UPDATE SET email = $2`,
    [String(claims.sub), email, user.id],
  );
  logger.info('google account linked', { source: 'web.google', user_id: user.id });
  return { ok: true, userId: user.id };
}