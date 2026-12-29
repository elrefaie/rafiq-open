// Meeting routes. All under /web/meetings, guarded by the web session plus a CSRF token.
// The raw body is written straight to disk, so long recordings are not held entirely in memory.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { query } from '../db.js';
import { sendJson } from '../http.js';
import { logger } from '../logger.js';
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, readSession, sessionSecret } from '../web/auth.js';
import { meetingPage, meetingsPage } from '../web/meetings.js';
import {
  MAX_CHUNK_BYTES,
  MAX_UPLOAD_BYTES,
  TMP_ROOT,
  addChunk,
  addUpload,
  buildTranscript,
  createMeeting,
  deleteMeeting,
  finishRecording,
  getMeeting,
  listMeetings,
  lastSpeakerNames,
  reprocessMeeting,
  audioStatus,
  meetingChunks,
  meetingSpeakers,
  renameSpeakers,
  requeue,
} from '../meetings.js';
import { completeTask, tasksForMeeting } from '../tasks.js';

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

async function currentUser(req) {
  const session = await readSession(parseCookies(req)[SESSION_COOKIE]);
  if (!session) return null;
  const { rows } = await query("SELECT id, display_name, role, status FROM users WHERE id = $1 AND status = 'active'", [session.userId]);
  return rows[0] || null;
}

// The same display preferences as the other pages: language and theme from the cookie.
function prefs(req) {
  const cookies = parseCookies(req);
  return { theme: cookies.rafiq_theme === 'dark' ? 'dark' : 'light', lang: cookies.rafiq_lang === 'en' ? 'en' : 'ar' };
}

function csrfOk(req, cookies, formToken = '') {
  const cookie = cookies.rafiq_csrf || '';
  const sent = String(req.headers['x-csrf'] || formToken || '');
  return Boolean(cookie && sent && cookie === sent);
}

function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    ...headers,
  });
  res.end(html);
}

function pageCsp(nonce) {
  return `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; form-action 'self'; base-uri 'none'`;
}

function csrfCookie(token) {
  return `rafiq_csrf=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

// The same CSRF token as the other web pages (an HMAC of the session secret and the user id),
// so the two sets of pages do not break each other's cookie.
async function csrfFor(user) {
  const secret = await sessionSecret();
  return crypto.createHmac('sha256', secret).update(`csrf:${user.id}`).digest('base64url');
}

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('too large'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readRawToFile(req, filePath, maxBytes) {
  const handle = await fs.open(filePath, 'w');
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('too large');
        err.code = 413;
        throw err;
      }
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
  return size;
}

function readForm(req, maxBytes = 64 * 1024) {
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
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')).entries())));
    req.on('error', () => resolve({}));
  });
}

function redirect(res, location) {
  res.writeHead(303, { location });
  res.end();
}

async function handleGet(req, res, url) {
  const user = await currentUser(req);
  if (!user) return redirect(res, '/login');
  const parts = url.pathname.split('/').filter(Boolean); // ['web','meetings',id?,...]
  const nonce = crypto.randomBytes(16).toString('base64url');
  const token = await csrfFor(user);

  const pref = prefs(req);

  if (parts.length === 2) {
    const meetings = await listMeetings(user.id);
    const html = meetingsPage({ user, meetings, csrf: token, nonce, theme: pref.theme, lang: pref.lang });
    return sendHtml(res, 200, html, { 'set-cookie': csrfCookie(token), 'content-security-policy': pageCsp(nonce) });
  }

  const id = Number(parts[2]);
  if (!Number.isFinite(id) || id <= 0) return sendJson(res, 404, { ok: false });
  const meeting = await getMeeting(user.id, id);
  if (!meeting) return sendJson(res, 404, { ok: false, error: 'not found' });

  if (parts[3] === 'state') {
    const chunks = await meetingChunks(id);
    return sendJson(res, 200, {
      ok: true,
      status: meeting.status,
      error: meeting.error,
      chunks: chunks.length,
      done: chunks.filter((c) => c.status === 'done').length,
    });
  }

  const [speakers, transcript, chunks, previous, tasks, audio] = await Promise.all([
    meetingSpeakers(id),
    buildTranscript(id),
    meetingChunks(id),
    lastSpeakerNames(user.id, id),
    tasksForMeeting(user.id, id),
    audioStatus(id),
  ]);
  const html = meetingPage({
    user,
    meeting,
    speakers,
    lines: transcript.lines,
    chunks,
    audio,
    previousNames: previous,
    tasks,
    csrf: token,
    nonce,
    theme: pref.theme,
    lang: pref.lang,
  });
  return sendHtml(res, 200, html, { 'set-cookie': csrfCookie(token), 'content-security-policy': pageCsp(nonce) });
}

async function handlePost(req, res, url) {
  const user = await currentUser(req);
  if (!user) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  const cookies = parseCookies(req);
  const parts = url.pathname.split('/').filter(Boolean); // ['web','meetings',...]
  const action = parts[2] || '';
  const contentType = String(req.headers['content-type'] || '');

  // /web/meetings/new
  if (action === 'new') {
    const form = await readForm(req);
    if (!csrfOk(req, cookies, form.csrf)) return sendJson(res, 400, { ok: false, error: 'csrf' });
    const meeting = await createMeeting(user.id, form.title);
    return sendJson(res, 200, { ok: true, id: meeting.id });
  }

  const id = Number(action);
  if (!Number.isFinite(id) || id <= 0) return sendJson(res, 404, { ok: false });
  const meeting = await getMeeting(user.id, id);
  if (!meeting) return sendJson(res, 404, { ok: false, error: 'not found' });
  const sub = parts[3] || '';

  if (sub === 'chunk') {
    if (!csrfOk(req, cookies)) return sendJson(res, 400, { ok: false, error: 'csrf' });
    const idx = Number(url.searchParams.get('idx'));
    let buffer;
    try {
      buffer = await readRaw(req, MAX_CHUNK_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 413 ? 413 : 400, { ok: false, error: 'The chunk is over the limit' });
    }
    try {
      await addChunk(id, idx, buffer, contentType);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: String(err.message || err) });
    }
    return sendJson(res, 200, { ok: true, idx });
  }

  if (sub === 'upload') {
    if (!csrfOk(req, cookies)) return sendJson(res, 400, { ok: false, error: 'csrf' });
    const dir = path.join(TMP_ROOT, String(id));
    await fs.mkdir(dir, { recursive: true });
    const temp = path.join(dir, 'upload.bin');
    try {
      const size = await readRawToFile(req, temp, MAX_UPLOAD_BYTES);
      if (!size) return sendJson(res, 400, { ok: false, error: 'The file is empty' });
      const count = await addUpload(id, temp);
      return sendJson(res, 200, { ok: true, chunks: count });
    } catch (err) {
      const status = err.code === 413 ? 413 : 400;
      return sendJson(res, status, { ok: false, error: err.code === 413 ? 'The file is over 120 MB' : String(err.message || err) });
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }

  // The other actions come from a plain form (form-urlencoded)
  const form = await readForm(req);
  if (!csrfOk(req, cookies, form.csrf)) {
    return sendHtml(res, 400, '<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8"><p>Request refused: the security token does not match. Go back to the page and try again.</p>', { 'content-type': 'text/html; charset=utf-8' });
  }

  if (sub === 'finish') {
    await finishRecording(id);
    return sendJson(res, 200, { ok: true, status: 'transcribing' });
  }

  if (sub === 'finish-form') {
    await finishRecording(id);
    return redirect(res, `/web/meetings/${id}`);
  }

  if (sub === 'speakers') {
    // A name is applied only if the user confirmed it for that speaker. Any guessed or
    // unconfirmed name stays S1/S2 in the transcript, the summary and the points.
    const mapping = {};
    for (const [key, value] of Object.entries(form)) {
      if (!key.startsWith('name_')) continue;
      const label = key.slice(5);
      if (!form[`confirm_${label}`]) continue;
      mapping[label] = value;
    }
    if (Object.keys(mapping).length) {
      await renameSpeakers(id, mapping);
    }
    return redirect(res, `/web/meetings/${id}`);
  }

  if (sub === 'analyze') {
    await requeue(id);
    return redirect(res, `/web/meetings/${id}`);
  }

  if (sub === 'reprocess') {
    const trim = String(form.trim || '') !== '0';
    const result = await reprocessMeeting(id, { trim });
    if (!result.ok) {
      return sendHtml(res, 409, `<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8"><p>${result.error}</p><p><a href="/web/meetings/${id}">Back</a></p>`, { 'content-type': 'text/html; charset=utf-8' });
    }
    return redirect(res, `/web/meetings/${id}`);
  }

  if (sub === 'task-done') {
    await completeTask(user.id, Number(form.id));
    return redirect(res, `/web/meetings/${id}`);
  }

  if (sub === 'delete') {
    await deleteMeeting(user.id, id);
    return redirect(res, '/web/meetings');
  }

  return sendJson(res, 404, { ok: false });
}

export const meetingRoutes = [
  { method: 'GET', path: '/web/meetings', prefix: true, handler: handleGet },
  { method: 'POST', path: '/web/meetings', prefix: true, handler: handlePost },
];
