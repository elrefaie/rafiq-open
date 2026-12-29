// Web routes: sign-in with a username and password, password setup from a bot token, and sign-out.
// The session is a signed HttpOnly cookie, and the role is read from the database on every request, not from the cookie.
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { query, recentErrors } from '../db.js';
import { readBody, sendJson } from '../http.js';
import { monthlyReport, setStatus } from '../expenses.js';
import { cancelReminder, deleteNote, editNote, listNotes, listReminders } from '../manage.js';
import { listMembers, setMemberStatus } from '../members.js';
import { setPreferences } from '../users.js';
import { getMedia, saveMedia } from '../media-store.js';
import * as llm from '../llm/index.js';
import { reply } from '../service.js';
import { buildWebStatus } from '../web/status-data.js';
import { formatLocalFull } from '../time.js';
import { setReminder } from '../tools/reminders.js';
import { notesTool } from '../tools/notes.js';
import { limitFor, usageReport, usageToday } from '../usage.js';
import { incomePage } from '../web/income.js';
import { monjazOverview } from './monjaz.js';
import {
  adminPage,
  homePage,
  chatPage,
  csrfField,
  expensesPage, automationsPage,
  notesPage,
  remindersPage,
  statusPage,
} from '../web/app.js';
import { logger } from '../logger.js';
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionSecret,
  checkPassword,
  clearAttempts,
  hashPassword,
  consumeSetupToken,
  createSession,
  hasPassword,
  readSession,
  recordAttempt,
  setPassword,
  tooManyAttempts,
} from '../web/auth.js';
import { joinDonePage, joinPage, loginPage, setupPage } from '../web/pages.js';
import { checkSignup, cleanUsername, joinRateLimited, recordJoinAttempt } from '../web/join.js';
import { t } from '../web/i18n.js';
import {
  buildAuthUrl,
  consumeState,
  createState,
  exchangeCode,
  googleEnabled,
  linkUser,
  verifyIdToken,
} from '../web/google.js';

const MAX_BODY = 8 * 1024;

function layout503(message) {
  return `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><title>Rafiq</title></head><body><p>${message}</p></body></html>`;
}

// Identity files (CSS and logos): fixed extensions only, and no nested path.
const STATIC_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

// The PWA manifest: it lets the site install as an app, and it is the same file the TWA reads
// to build the APK. The icons are 192 and 512 PNGs using the same green bot icon.
function manifestJson() {
  return {
    name: 'Rafiq - the owner assistant',
    short_name: 'Rafiq',
    description: 'The personal assistant: chat, notes, reminders and expenses.',
    lang: 'ar',
    dir: 'rtl',
    start_url: '/web',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#EFEAE2',
    theme_color: '#0E7C66',
    icons: [
      { src: '/static/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/static/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/static/icon-1024.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' },
    ],
  };
}

async function staticFile(req, res, url) {
  const name = path.basename(String(url.pathname.replace('/static/', '') || ''));
  const ext = path.extname(name).toLowerCase();
  const type = STATIC_TYPES[ext];
  if (!name || !type) return sendHtml(res, 404, '');
  try {
    const buffer = await readFile(path.join(process.cwd(), 'src/web/static', name));
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(buffer);
  } catch {
    sendHtml(res, 404, '');
  }
}

// assetlinks.json: links the Android app to the site so it opens without an address bar.
// The fingerprint comes from a file in the repository (not a secret: a certificate fingerprint is public).
async function assetLinks(res) {
  try {
    const buffer = await readFile(path.join(process.cwd(), 'src/web/static/assetlinks.json'));
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
    });
    res.end(buffer);
  } catch {
    sendJson(res, 404, { error: 'no asset links' });
  }
}

function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    // HTML pages are not cached, so any change shows at once instead of an hour later.
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; form-action 'self'; base-uri 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    ...headers,
  });
  res.end(html);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { location, ...headers });
  res.end();
}

function parseCookies(req) {
  const raw = String(req.headers.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

function sessionCookie(value, maxAge = SESSION_MAX_AGE_SECONDS) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function readForm(req, maxBytes = MAX_BODY) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        resolve({});
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      resolve(Object.fromEntries(params.entries()));
    });
    req.on('error', () => resolve({}));
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || null;
}

// Display preferences: the theme (light or dark) is kept in a cookie, light by default.
function prefs(req) {
  const cookies = parseCookies(req);
  const theme = cookies.rafiq_theme === 'dark' ? 'dark' : 'light';
  const lang = cookies.rafiq_lang === 'ar' ? 'ar' : 'en';
  return { theme, lang };
}

async function prefToggle(req, res, url) {
  const cookies = [];
  const theme = url.searchParams.get('theme');
  if (theme) {
    cookies.push(`rafiq_theme=${theme === 'dark' ? 'dark' : 'light'}; Path=/; SameSite=Lax; Max-Age=31536000`);
  }
  const lang = url.searchParams.get('lang');
  if (lang) {
    cookies.push(`rafiq_lang=${lang === 'en' ? 'en' : 'ar'}; Path=/; SameSite=Lax; Max-Age=31536000`);
  }
  // We also save the preference on the account when the user is signed in, so it follows them to any device.
  const session = await readSession(parseCookies(req)[SESSION_COOKIE]);
  if (session && (theme || lang)) {
    await setPreferences(session.userId, {
      lang: lang ? (lang === 'en' ? 'en' : 'ar') : null,
      theme: theme ? (theme === 'dark' ? 'dark' : 'light') : null,
    });
  }
  const back = String(url.searchParams.get('back') || '');
  const target = back.startsWith('/') && !back.startsWith('//') ? back : req.headers.referer && String(req.headers.referer).includes('/web') ? String(req.headers.referer).replace(/^https?:\/\/[^/]+/, '') : '/web';
  res.writeHead(303, { location: target, 'set-cookie': cookies });
  res.end();
}

async function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  const session = await readSession(token);
  if (!session) return null;
  const { rows } = await query(
    "SELECT id, display_name, role, status FROM users WHERE id = $1 AND status = 'active'",
    [session.userId],
  );
  return rows[0] || null;
}

// Open sign-up: anyone with the link can create an account, but it stays pending until
// the owner activates it from /web/admin. A rate limit per IP plus a bot trap on the form.
async function joinPageHandler(req, res) {
  const { theme, lang } = prefs(req);
  return sendHtml(res, 200, joinPage({ theme, lang, started: Date.now() }));
}

async function joinSubmit(req, res) {
  const { theme, lang } = prefs(req);
  const form = await readForm(req);
  const ip = clientIp(req);
  const started = Number(form.started || 0);
  const elapsedMs = started > 0 ? Date.now() - started : 0;
  const check = checkSignup({
    name: form.name,
    username: form.username,
    password: form.password,
    confirm: form.confirm,
    trap: form.website,
    elapsedMs,
  });
  if (!check.ok) {
    logger.warn('join rejected', { source: 'web.join', ip, bot: Boolean(check.bot) });
    if (check.bot) return sendHtml(res, 400, layout503('Request refused.'));
    return sendHtml(res, 400, joinPage({ error: check.error, values: check.values, started: Date.now(), theme, lang }));
  }
  if (joinRateLimited(ip)) {
    logger.warn('join rate limited', { source: 'web.join', ip });
    return sendHtml(res, 429, layout503('Too many attempts from this device. Wait a while and try again.'));
  }
  recordJoinAttempt(ip);

  const { username, name } = check.values;
  const taken = await query('SELECT 1 FROM users WHERE lower(coalesce(web_username, \'\')) = $1 LIMIT 1', [username]);
  if (taken.rows[0]) {
    return sendHtml(res, 409, joinPage({ error: 'That username is taken.', values: { name, username: '' }, started: Date.now(), theme, lang }));
  }
  const { rows } = await query(
    `INSERT INTO users (display_name, role, status, web_username, timezone)
     VALUES ($1, 'member', 'pending', $2, $3)
     RETURNING id`,
    [name, username, config.timezone],
  );
  const userId = rows[0].id;
  await query(
    `INSERT INTO web_credentials (user_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()`,
    [userId, await hashPassword(String(form.password))],
  );
  logger.info('join request created', { source: 'web.join', user_id: userId });
  return sendHtml(res, 201, joinDonePage({ theme, lang }));
}

async function loginPageHandler(req, res) {
  const owner = await query("SELECT id FROM users WHERE role = 'owner' LIMIT 1");
  const has = owner.rows[0] ? await hasPassword(owner.rows[0].id) : false;
  return sendHtml(res, 200, loginPage({ hasPassword: has, theme: prefs(req).theme, lang: prefs(req).lang }));
}

async function loginSubmit(req, res) {
  const form = await readForm(req);
  // Accepts the display name, the fixed username, or the linked email. A leading @ is stripped.
  const username = String(form.username || '').trim().toLowerCase().replace(/@+$/, '');
  const password = String(form.password || '');
  const ip = clientIp(req);

  if (await tooManyAttempts(username, ip)) {
    logger.warn('login rate limited', { source: 'web.login', ip });
    return sendHtml(res, 429, loginPage({ error: 'Too many attempts. Wait fifteen minutes and try again.' }));
  }

  const { rows } = await query(
    `SELECT u.id, u.role, u.status, u.lang, u.theme FROM users u
      LEFT JOIN web_credentials c ON c.user_id = u.id
      WHERE c.user_id IS NOT NULL
        AND (
          lower(coalesce(u.display_name, '')) = $1
          OR lower(coalesce(u.web_username, '')) = $1
          OR EXISTS (
            SELECT 1 FROM web_identities i
             WHERE i.user_id = u.id AND lower(coalesce(i.email, '')) = $1
          )
        )
      LIMIT 1`,
    [username],
  );
  const user = rows[0];
  const ok = user ? await checkPassword(user.id, password) : false;
  if (!ok) {
    await recordAttempt(username, ip);
    logger.warn('login failed', { source: 'web.login', username });
    return sendHtml(res, 401, loginPage({ error: 'The name or password is wrong.' }));
  }
  if (user.status === 'pending') {
    logger.warn('login pending', { source: 'web.login', user_id: user.id });
    return sendHtml(res, 403, loginPage({ error: t(prefs(req).lang, 'pending_login') }));
  }
  if (user.status !== 'active') {
    logger.warn('login blocked', { source: 'web.login', user_id: user.id, status: user.status });
    return sendHtml(res, 403, loginPage({ error: 'This account is suspended.' }));
  }

  await clearAttempts(username);
  const token = await createSession(user.id);
  logger.info('login ok', { source: 'web.login', user_id: user.id });
  // The saved user settings (language, theme) come with the session, so the page opens the way they set it.
  const cookieList = [sessionCookie(token)];
  if (user.lang === 'ar' || user.lang === 'en') cookieList.push(`rafiq_lang=${user.lang}; Path=/; SameSite=Lax; Max-Age=31536000`);
  if (user.theme === 'dark' || user.theme === 'light') cookieList.push(`rafiq_theme=${user.theme}; Path=/; SameSite=Lax; Max-Age=31536000`);
  return redirect(res, '/web/chat', { 'set-cookie': cookieList });
}

async function logout(req, res) {
  return redirect(res, '/login', { 'set-cookie': sessionCookie('', 0) });
}

async function setupForm(req, res, url) {
  const token = String(url.searchParams.get('token') || '');
  return sendHtml(res, 200, setupPage({ token, theme: prefs(req).theme, lang: prefs(req).lang }));
}

async function setupSubmit(req, res) {
  const form = await readForm(req);
  const token = String(form.token || '');
  const password = String(form.password || '');
  const confirm = String(form.confirm || '');
  if (password.length < 8) return sendHtml(res, 400, setupPage({ token, theme: prefs(req).theme, lang: prefs(req).lang, error: t(prefs(req).lang, 'setup_password') }));
  if (password !== confirm) return sendHtml(res, 400, setupPage({ token, error: 'The two passwords do not match.' }));

  const userId = await consumeSetupToken(token);
  if (!userId) return sendHtml(res, 400, setupPage({ token: '', error: 'That link has expired or was already used. Ask for a new one from the bot.' }));

  await setPassword(userId, password);
  logger.info('web password set', { source: 'web.setup', user_id: userId });
  return redirect(res, '/login');
}

// The chat is the app: anyone landing on /web is sent straight to the conversation.
async function home(req, res) {
  const user = await currentUser(req);
  if (!user) return redirect(res, '/login');
  return redirect(res, '/web/chat');
}

async function dashboard(req, res) {
  const user = await currentUser(req);
  if (!user) return redirect(res, '/login');
  const usage = await usageToday(user.id, user.timezone || config.timezone);
  const labels = { messages: 'Messages', searches: 'Searches', images: 'Images', videos: 'Video' };
  const rows = ['messages', 'searches', 'images', 'videos'].map((kind) => {
    const limit = limitFor(kind, user);
    return {
      label: labels[kind],
      used: Number(usage[kind] || 0),
      limit: limit === Infinity ? null : limit,
    };
  });
  const html = homePage({ user, usage: rows, theme: prefs(req).theme, lang: prefs(req).lang });
  return sendHtml(res, 200, html);
}

// Google sign-in: we go to Google with a random state, and verify it on the way back before anything else.
async function googleStart(req, res) {
  if (!googleEnabled()) return sendHtml(res, 503, layout503('Google sign-in is not configured on the server yet.'));
  const state = await createState();
  return redirect(res, buildAuthUrl(state));
}

async function googleCallback(req, res, url) {
  if (!googleEnabled()) return sendHtml(res, 503, layout503('Google sign-in is not configured on the server yet.'));
  const state = String(url.searchParams.get('state') || '');
  const code = String(url.searchParams.get('code') || '');
  if (!(await consumeState(state))) {
    return sendHtml(res, 400, loginPage({ error: 'The state is invalid or expired. Try signing in again.' }));
  }
  if (!code) return sendHtml(res, 400, loginPage({ error: 'Google did not return a sign-in code.' }));
  try {
    const tokens = await exchangeCode(code);
    const claims = await verifyIdToken(tokens.id_token);
    const linked = await linkUser(claims);
    if (!linked.ok) return sendHtml(res, 403, loginPage({ error: linked.error }));
    const session = await createSession(linked.userId);
    return redirect(res, '/web', { 'set-cookie': sessionCookie(session) });
  } catch (err) {
    logger.warn('google login failed', { source: 'web.google', error: String(err).slice(0, 200) });
    return sendHtml(res, 502, loginPage({ error: 'Google sign-in failed. Try again or sign in with the password.' }));
  }
}

// ---------- The protected area ----------
// A stable CSRF token per user (an HMAC over the session key), placed in a cookie and in a
// hidden form field, and the POST is refused when the two do not match.
async function csrfToken(userId) {
  const secret = await sessionSecret();
  return crypto.createHmac('sha256', secret).update(`csrf:${userId}`).digest('base64url');
}

function csrfCookie(token) {
  return `rafiq_csrf=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

async function guard(req) {
  const user = await currentUser(req);
  if (!user) return { user: null };
  const token = await csrfToken(user.id);
  const cookieToken = parseCookies(req).rafiq_csrf || '';
  return { user, token, cookieToken };
}

function requireCsrf(req, form) {
  const cookieToken = parseCookies(req).rafiq_csrf || '';
  const formToken = String(form.csrf || '');
  return Boolean(cookieToken && formToken && cookieToken === formToken);
}

async function protectedPage(req, res, render) {
  const { user, token } = await guard(req);
  if (!user) return redirect(res, '/login');
  const html = await render(user, token, prefs(req));
  return sendHtml(res, 200, html, { 'set-cookie': csrfCookie(token) });
}

async function protectedPost(req, res, run, back = '/web') {
  const { user } = await guard(req);
  if (!user) return redirect(res, '/login');
  const form = await readForm(req);
  if (!requireCsrf(req, form)) {
    return sendHtml(res, 400, layout503('Request refused: the protection token does not match. Reload the page and try again.'));
  }
  await run(user, form);
  return redirect(res, back);
}

async function chatGet(req, res) {
  const { user, token } = await guard(req);
  if (!user) return redirect(res, '/login');
  const pref = prefs(req);
  const { rows } = await query(
    `SELECT id, role, content, read_at, created_at FROM messages
      WHERE user_id = $1 AND role IN ('user','assistant') AND content <> ''
      ORDER BY id DESC LIMIT 50`,
    [user.id],
  );
  const nonce = crypto.randomBytes(16).toString('base64url');
  const html = chatPage({
    user,
    messages: rows.reverse(),
    csrf: token,
    theme: pref.theme,
    lang: pref.lang,
    nonce,
  });
  // The small read-marker script is allowed by nonce only.
  return sendHtml(res, 200, html, {
    'set-cookie': csrfCookie(token),
    'content-security-policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; form-action 'self'; base-uri 'none'; connect-src 'self'`,
  });
}

// Message read state: returns the last 50 messages for the user and the read marker only.
async function chatState(req, res) {
  const { user } = await guard(req);
  if (!user) return sendJson(res, 401, { ok: false });
  const { rows } = await query(
    `SELECT id, (read_at IS NOT NULL) AS read FROM messages
      WHERE user_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 50`,
    [user.id],
  );
  return sendJson(res, 200, { ok: true, messages: rows });
}

async function chatPost(req, res) {
  return protectedPost(req, res, async (user, form) => {
    const text = String(form.text || '').trim();
    if (!text) return;
    await reply({ user, text, channel: 'web' });
  }, '/web/chat');
}

// A voice note from the web page: we take the recording as base64, transcribe it, then follow the same path
// as text messages so the reply is stored in the same conversation.
// Chat media: a photo or voice note is served to the user who owns it only.
async function mediaFile(req, res, url) {
  const { user } = await guard(req);
  if (!user) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  const id = Number(String(url.pathname).split('/').pop());
  const row = await getMedia(user.id, id);
  if (!row) return sendJson(res, 404, { ok: false, error: 'not found' });
  res.writeHead(200, {
    'content-type': row.mime || 'application/octet-stream',
    'cache-control': 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  res.end(row.bytes);
}

async function chatVoice(req, res) {
  const { user } = await guard(req);
  if (!user) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  const form = await readForm(req, 8 * 1024 * 1024);
  if (!requireCsrf(req, form)) return sendJson(res, 400, { ok: false, error: 'csrf' });
  const raw = String(form.audio || '');
  if (!raw) return sendJson(res, 400, { ok: false, error: 'no audio' });
  const data = Buffer.from(raw, 'base64');
  if (!data.length) return sendJson(res, 400, { ok: false, error: 'empty audio' });
  if (data.length > 6 * 1024 * 1024) return sendJson(res, 413, { ok: false, error: 'too large' });
  let text = '';
  try {
    const transcript = await llm.transcribe({ data: data.toString('base64'), mimeType: String(form.mime || 'audio/webm') });
    text = String(transcript || '').trim();
  } catch (err) {
    logger.warn('web voice transcription failed', err, { source: 'web.chatVoice' });
    return sendJson(res, 502, { ok: false, error: 'transcribe failed' });
  }
  if (!text || /^\[.+\]$/.test(text)) return sendJson(res, 200, { ok: false, error: 'empty transcript' });
  await reply({ user, text, channel: 'web' });
  logger.info('web voice message handled', { source: 'web.chatVoice', user_id: user.id });
  return sendJson(res, 200, { ok: true, transcript: text });
}

// Income streams: personal data - owner only.
async function incomeGet(req, res) {
  const { user, token } = await guard(req);
  if (!user) return redirect(res, '/login');
  if (user.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  const pref = prefs(req);
  const html = incomePage({ user, lang: pref.lang, theme: pref.theme });
  return sendHtml(res, 200, html, { 'set-cookie': csrfCookie(token) });
}

async function notesGet(req, res) {
  return protectedPage(req, res, async (user, token, pref) =>
    notesPage({ user, notes: await listNotes(user.id, { limit: 20 }), csrf: token, theme: pref.theme, lang: pref.lang }));
}

async function notesNew(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await notesTool({ action: 'save', title: form.title, body: form.body }, user);
  });
}

async function notesEdit(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await editNote(user.id, Number(form.id), { title: form.title, body: form.body });
  });
}

async function notesDelete(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await deleteNote(user.id, Number(form.id));
  });
}

async function remindersGet(req, res) {
  return protectedPage(req, res, async (user, token, pref) => {
    const rows = await listReminders(user.id, { limit: 20 });
    const tz = user.timezone || config.timezone;
    return remindersPage({
      user,
      reminders: rows.map((row) => ({
        id: row.id,
        text: row.text,
        due_at_local: formatLocalFull(new Date(row.due_at), tz),
      })),
      csrf: token,
      theme: pref.theme,
      lang: pref.lang,
    });
  });
}

async function remindersNew(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await setReminder({ text: form.text, when: form.when }, user);
  });
}

async function remindersCancel(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await cancelReminder(user.id, Number(form.id));
  });
}

async function expensesGet(req, res) {
  return protectedPage(req, res, async (user, token, pref) => {
    const report = await monthlyReport(user.id); if (pref.lang === 'en') report.month = englishMonth(report.monthIso);
    const { rows } = await query(
      "SELECT id, amount, currency, category, note FROM expenses WHERE user_id = $1 AND status = 'pending' ORDER BY id DESC LIMIT 20",
      [user.id],
    );
    return expensesPage({ user, report, pending: rows, csrf: token, theme: pref.theme, lang: pref.lang });
  });
}

async function expensesConfirm(req, res) {
  return protectedPost(req, res, async (user, form) => {
    await setStatus(user.id, Number(form.id), 'confirmed');
  });
}

async function statusGet(req, res) {
  // The status page holds provider details and numbers, so it opens for the owner only.
  const viewer = await currentUser(req);
  if (!viewer) return redirect(res, '/login');
  if (viewer.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  return protectedPage(req, res, async (user, token, pref) => {
    const status = await buildWebStatus(user.id);
    return statusPage({ user, status, theme: pref.theme, lang: pref.lang });
  });
}

async function adminGet(req, res) {
  const { user, token } = await guard(req);
  if (!user) return redirect(res, '/login');
  if (user.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  const [members, usage, errors, monjaz] = await Promise.all([listMembers(), usageReport(config.timezone), recentErrors(10), monjazOverview(50).catch(() => [])]);
  // The latest messages: they let the owner confirm himself that the voice note, photo or file arrived and was answered,
  // without anyone reading the database from outside.
  const { rows: recent } = await query(
    `SELECT m.id, m.role, m.tool_name, m.kind, left(m.content, 140) AS preview, m.created_at,
            u.id AS user_id, u.display_name, u.web_username
       FROM messages m
       LEFT JOIN users u ON u.id = m.user_id
      ORDER BY m.id DESC LIMIT 12`,
  );
  const { rows: improvements } = await query(
    `SELECT id, summary, branch, pr_number, status, reason, created_at
       FROM self_edits ORDER BY id DESC LIMIT 10`,
  );
  const { rows: providerEvents } = await query(
    'SELECT provider, kind, error, created_at FROM provider_events ORDER BY id DESC LIMIT 10',
  ).catch(() => ({ rows: [] }));
  const { rows: scanRows } = await query("SELECT value FROM settings WHERE key = 'news_scan'").catch(() => ({ rows: [] }));
  let newsScan = null;
  try {
    newsScan = scanRows[0]?.value ? JSON.parse(scanRows[0].value) : null;
  } catch {
    newsScan = null;
  }
  const { rows: selftestRows } = await query("SELECT value FROM settings WHERE key = 'tts_selftest'");
  let tts = null;
  try {
    tts = selftestRows[0]?.value ? JSON.parse(selftestRows[0].value) : null;
  } catch {
    tts = null;
  }
  const pref = prefs(req);
  const adminHtml = adminPage({
    user, members, usage, errors, csrf: token, tts, recent, improvements, providerEvents, monjaz, newsScan,
    theme: pref.theme, lang: pref.lang,
  });
  return sendHtml(res, 200, adminHtml, { 'set-cookie': csrfCookie(token) });
}

// The voice test button: it runs a real speech generation and records the result in settings.
async function adminTtsTest(req, res) {
  const { user } = await guard(req);
  if (!user) return redirect(res, '/login');
  if (user.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  const form = await readForm(req);
  if (!requireCsrf(req, form)) return sendHtml(res, 400, layout503('Request refused.'));
  const { ttsFullTest } = await import('../tts.js');
  const result = await ttsFullTest();
  await query(
    "INSERT INTO settings (key, value) VALUES ('tts_selftest', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify(result)],
  );
  return redirect(res, '/web/admin');
}

// The news audio check: it generates the real voice note that would be sent and saves it in media
// so the owner can hear it and see its real length, without anything going out on Telegram.
async function adminNewsVoice(req, res) {
  const { user } = await guard(req);
  if (!user) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  if (user.role !== 'owner') return sendJson(res, 404, { ok: false, error: 'not found' });
  const form = await readForm(req);
  if (!requireCsrf(req, form)) return sendJson(res, 400, { ok: false, error: 'csrf' });
  const { unsentNews } = await import('../news.js');
  const { buildNewsVoiceNote } = await import('../scheduler.js');
  const items = await unsentNews(12);
  if (!items.length) return sendJson(res, 200, { ok: true, items: 0, message: 'No news is waiting' });
  try {
    const note = await buildNewsVoiceNote(items);
    if (!note) return sendJson(res, 200, { ok: false, error: 'There is no text to turn into audio' });
    const mime = note.kind === 'voice' ? 'audio/ogg' : 'audio/wav';
    const mediaId = await saveMedia(user.id, { kind: 'voice', mime, bytes: note.buffer });
    logger.info('admin news voice built', {
      source: 'web.adminNewsVoice', items: note.items.length, seconds: note.seconds,
    });
    return sendJson(res, 200, {
      ok: true,
      items: note.items.length,
      ids: note.items.map((row) => row.id),
      kind: note.kind,
      seconds: note.seconds,
      bytes: note.buffer.length,
      mediaId,
      mediaUrl: mediaId ? `/web/media/${mediaId}` : null,
      script: note.script,
    });
  } catch (err) {
    logger.warn('admin news voice failed', err, { source: 'web.adminNewsVoice' });
    return sendJson(res, 500, { ok: false, error: String(err.message || err).slice(0, 200) });
  }
}

// The revert button: it reverts the last deployed improvement through a new branch on the same test
// gate. The gate takes about a minute, so we mark the row at once and leave the revert
// running in the background instead of hanging the page.
async function adminRevert(req, res) {
  const { user } = await guard(req);
  if (!user) return redirect(res, '/login');
  if (user.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  const form = await readForm(req);
  if (!requireCsrf(req, form)) return sendHtml(res, 400, layout503('Request refused.'));
  let id = Number(form.id) || 0;
  if (!id) {
    const { rows } = await query(
      "SELECT id FROM self_edits WHERE status IN ('verified','deployed','merged_waiting') ORDER BY id DESC LIMIT 1",
    );
    id = rows[0]?.id || 0;
  }
  if (!id) return redirect(res, '/web/admin');
  const { rows } = await query(
    "UPDATE self_edits SET status = 'reverting' WHERE id = $1 AND status IN ('verified','deployed','merged_waiting') RETURNING id",
    [id],
  );
  if (!rows[0]) return redirect(res, '/web/admin');
  const { revertEdit } = await import('../improve.js');
  revertEdit({ user, id, reason: 'owner request from the admin panel' }).catch((err) => {
    logger.error('manual revert failed', err, { source: 'web.admin.revert', id });
    query("UPDATE self_edits SET status = 'deployed' WHERE id = $1 AND status = 'reverting'", [id]).catch(() => {});
  });
  return redirect(res, '/web/admin');
}

async function adminMember(req, res) {
  const { user } = await guard(req);
  if (!user) return redirect(res, '/login');
  if (user.role !== 'owner') return sendHtml(res, 404, layout503('Page not found.'));
  const form = await readForm(req);
  if (!requireCsrf(req, form)) return sendHtml(res, 400, layout503('Request refused.'));
  await setMemberStatus(user.id, Number(form.id), String(form.status || 'active'));
  return redirect(res, '/web/admin');
}

export const webRoutes = [
  // The PWA manifest and assetlinks for the Android app (TWA): they must be reachable without
  // a sign-in so Android can read them.
  {
    method: 'GET',
    path: '/manifest.webmanifest',
    handler: (req, res) => {
      res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=300' });
      res.end(JSON.stringify(manifestJson()));
    },
  },
  { method: 'GET', path: '/.well-known/assetlinks.json', handler: (req, res) => assetLinks(res) },
  { method: 'GET', path: '/join', handler: joinPageHandler },
  { method: 'POST', path: '/join', handler: joinSubmit },
  { method: 'GET', path: '/login', handler: loginPageHandler },
  { method: 'GET', path: '/pref', handler: prefToggle },
  { method: 'POST', path: '/login', handler: loginSubmit },
  { method: 'POST', path: '/logout', handler: logout },
  { method: 'GET', path: '/setup', handler: setupForm },
  { method: 'POST', path: '/setup', handler: setupSubmit },
  { method: 'GET', path: '/web', handler: home },
  { method: 'GET', path: '/web/home', handler: dashboard },
  // Every identity file has an explicit route, so a nested path is impossible.
  ...[
    'rafiq.css', 'mark.png', 'icon-192.png', 'icon-512.png',
    'icon-512-maskable.png', 'icon-1024.png', 'favicon-32.png', 'favicon-48.png', 'apple-touch-icon.png',
    'logo-light.svg', 'logo-dark.svg', 'wordmark-light.svg', 'wordmark-dark.svg',
    'og.png', 'card-ahmed.png',
  ].map(
    (name) => ({ method: 'GET', path: `/static/${name}`, handler: staticFile }),
  ),
  { method: 'GET', path: '/web/chat', handler: chatGet },
  { method: 'POST', path: '/web/chat', handler: chatPost },
  { method: 'POST', path: '/web/chat/voice', handler: chatVoice },
  { method: 'GET', path: '/web/media', prefix: true, handler: mediaFile },
  { method: 'GET', path: '/web/chat/state', handler: chatState },
  { method: 'GET', path: '/web/income', handler: incomeGet },
  { method: 'GET', path: '/web/notes', handler: notesGet },
  { method: 'POST', path: '/web/notes/new', handler: notesNew },
  { method: 'POST', path: '/web/notes/edit', handler: notesEdit },
  { method: 'POST', path: '/web/notes/delete', handler: notesDelete },
  { method: 'GET', path: '/web/reminders', handler: remindersGet },
  { method: 'POST', path: '/web/reminders/new', handler: remindersNew },
  { method: 'POST', path: '/web/reminders/cancel', handler: remindersCancel },
  { method: 'GET', path: '/web/expenses', handler: expensesGet },
  { method: 'POST', path: '/web/expenses/confirm', handler: expensesConfirm },
  { method: 'GET', path: '/web/automations', handler: automationsGet }, { method: 'POST', path: '/web/automations/toggle', handler: automationsToggle }, { method: 'POST', path: '/web/automations/delete', handler: automationsDelete }, { method: 'GET', path: '/web/status', handler: statusGet },
  { method: 'GET', path: '/web/admin', handler: adminGet },
  { method: 'POST', path: '/web/admin/member', handler: adminMember },
  { method: 'POST', path: '/web/admin/tts-test', handler: adminTtsTest },
  { method: 'POST', path: '/web/admin/news-voice', handler: adminNewsVoice },
  { method: 'POST', path: '/web/admin/revert', handler: adminRevert },
  { method: 'GET', path: '/auth/google', handler: googleStart },
  { method: 'GET', path: '/auth/google/callback', handler: googleCallback },
];
// The English month name for the expense card.
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function englishMonth(monthIso) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(monthIso || ''));
    if (!match) return monthIso;
    const name = MONTHS_EN[Number(match[2]) - 1];
    return name ? `${name} ${match[1]}` : monthIso;
}

// The automation screen: view, pause and clear without the user talking to Rafiq.
async function automationsGet(req, res) {
    return protectedPage(req, res, async (user, token, pref) => {
          const { listAutomations } = await import('../automations.js');
          const rows = withRunStatus(await listAutomations(user.id), user, pref);
          return automationsPage({ user, rows, csrf: token, theme: pref.theme, lang: pref.lang });
    });
}

async function automationsToggle(req, res) {
    return protectedPost(req, res, async (user, form) => {
          const { query } = await import('../db.js');
          await query('UPDATE automations SET enabled = NOT enabled WHERE id = $1 AND user_id = $2', [
                  Number(form.id) || 0,
                  user.id,
                ]);
    });
}

async function automationsDelete(req, res) {
    return protectedPost(req, res, async (user, form) => {
          const { deleteAutomation } = await import('../automations.js');
          await deleteAutomation(user.id, form.id);
    });
}

// The run state: when it last ran and when it runs next, in the user timezone.
function withRunStatus(rows, user, pref) {
      const ar = pref && pref.lang !== 'en';
      const tz = (user && user.timezone) || 'Africa/Cairo';
      const dayOf = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: tz });
      const today = dayOf(new Date());
      const nowMin = (() => {
                const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
                return h * 60 + m;
      })();
      return rows.map((row) => {
                const last = row.last_run_on ? dayOf(row.last_run_on) : null;
                const lastTxt = !last ? ('not yet') : (last === today ? ('today') : last);
                const parts = [`Last run: ${lastTxt}`];
                if (row.enabled !== false && row.every !== 'weekly' && (!row.trigger || row.trigger === 'time')) {
                              const [h, m] = String(row.at_time || '00:00').split(':').map(Number);
                              const done = last === today && (h * 60 + m) <= nowMin;
                              parts.push(`Next: ${done ? 'tomorrow' : 'today'} at ${row.at_time}`);
                }
                return { ...row, statusLine: parts.join(' · ') };
      });
}