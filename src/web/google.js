// الدخول بجوجل: OAuth 2.0 عادي (authorization code). مسموح بس للإيميلات اللي في
// قائمة سماح صريحة، عشان مايفتحش الباب لأي حساب جوجل على الدنيا. المسار كله
// مقفول لحد ما RF_GOOGLE_CLIENT_ID وRF_GOOGLE_CLIENT_SECRET يتظبطوا.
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

// الحالة (state) عشوائية ومحفوظة في الداتابيز، فمافيش CSRF على المسار ده.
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
  // الصلاحية ١٠ دقايق.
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
  if (!data.id_token) throw new Error('Google مارجّعش id_token');
  return data;
}

// بنتحقق من الـid_token عند جوجل نفسها بدل ما نفك التوقيع محليًا.
export async function verifyIdToken(idToken) {
  const url = `${config.google.tokenInfoUrl}?id_token=${encodeURIComponent(idToken)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Google tokeninfo ${res.status}: ${raw.slice(0, 200)}`);
  const claims = JSON.parse(raw);
  if (String(claims.aud) !== String(config.google.clientId)) throw new Error('aud غلط');
  if (String(claims.email_verified) !== 'true') throw new Error('الإيميل مش متأكد عند جوجل');
  return claims;
}

// ربط الحساب: الإيميل لازم يكون في قائمة السماح، وبيتربط بمستخدم واحد بس.
export async function linkUser(claims) {
  const email = String(claims.email || '').toLowerCase();
  if (!allowedEmails().includes(email)) return { ok: false, error: 'الإيميل ده مش مسموح له بالدخول.' };

  const { rows: linked } = await query(
    `SELECT u.id, u.role, u.status FROM web_identities i
       JOIN users u ON u.id = i.user_id
      WHERE i.provider = 'google' AND i.subject = $1 LIMIT 1`,
    [String(claims.sub)],
  );
  if (linked[0]) {
    if (linked[0].status !== 'active') return { ok: false, error: 'الحساب موقوف.' };
    return { ok: true, userId: linked[0].id };
  }

  // أول مرة: المالك بيدخل على حساب المالك، وأي إيميل مسموح تاني بياخد أول
  // حساب عضو موجود بنفس الاسم، ولو مفيش بيترفض لحد ما المالك يعمله دعوة.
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
  if (!user) return { ok: false, error: 'مفيش حساب مربوط بالإيميل ده. اطلب دعوة من المالك.' };
  if (user.status !== 'active') return { ok: false, error: 'الحساب موقوف.' };

  await query(
    `INSERT INTO web_identities (provider, subject, email, user_id) VALUES ('google', $1, $2, $3)
     ON CONFLICT (provider, subject) DO UPDATE SET email = $2`,
    [String(claims.sub), email, user.id],
  );
  logger.info('google account linked', { source: 'web.google', user_id: user.id });
  return { ok: true, userId: user.id };
}
