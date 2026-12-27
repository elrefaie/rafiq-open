// A direct HTTP request from Rafiq's own code, with a cookie session kept per site.
// This is what lets Rafiq open a portal that sits behind a login (like a supplier portal) instead of
// saying "I can't reach it". The guards: no internal or local address, at most two redirects,
// a 15-second timeout, a 2 MB response, and the account owner only.
import { logger } from '../logger.js';
import { query } from '../db.js';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 2;
const SESSION_KEY = 'web_sessions';

// Internal or local address? (SSRF guard)
export function blockedHost(host) {
  const raw = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (raw === 'localhost' || raw.endsWith('.localhost') || raw.endsWith('.local') || raw.endsWith('.internal')) return true;
  const v4 = raw.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (raw === '::1' || raw.startsWith('fc') || raw.startsWith('fd') || raw.startsWith('fe80')) return true;
  return false;
}

async function loadJar() {
  try {
    const { rows } = await query('SELECT value FROM settings WHERE key = $1', [SESSION_KEY]);
    return rows[0]?.value ? JSON.parse(rows[0].value) : {};
  } catch {
    return {};
  }
}

async function saveJar(jar) {
  await query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
    [SESSION_KEY, JSON.stringify(jar)],
  ).catch(() => {});
}

function cookiePairs(header) {
  return String(header || '')
    .split(/,(?=[^;]+=)/)
    .map((part) => part.split(';')[0].trim())
    .filter((part) => part.includes('='));
}

async function absorbCookies(origin, headers) {
  const setCookie = headers.getSetCookie ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean);
  if (!setCookie.length) return;
  const jar = await loadJar();
  jar[origin] = jar[origin] || {};
  for (const line of setCookie) {
    for (const pair of cookiePairs(line)) {
      const idx = pair.indexOf('=');
      jar[origin][pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }
  await saveJar(jar);
}

// Form fields: without them the model cannot send a login correctly.
export function parseForms(html) {
  const forms = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let match;
  while ((match = formRe.exec(String(html || ''))) && forms.length < 3) {
    const attrs = match[1] || '';
    const action = (attrs.match(/action\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    const method = ((attrs.match(/method\s*=\s*["']([^"']*)["']/i) || [])[1] || 'get').toUpperCase();
    const fields = [];
    const fieldRe = /<input\b([^>]*)>/gi;
    let field;
    while ((field = fieldRe.exec(match[2] || '')) && fields.length < 12) {
      const raw = field[1] || '';
      const name = (raw.match(/name\s*=\s*["']([^"']*)["']/i) || [])[1];
      if (!name) continue;
      const type = ((raw.match(/type\s*=\s*["']([^"']*)["']/i) || [])[1] || 'text').toLowerCase();
      const value = (raw.match(/value\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
      // The password field value is never returned in the response
      fields.push({ name, type, value: type === 'password' ? '' : value.slice(0, 80) });
    }
    forms.push({ action, method, fields });
  }
  return forms;
}

function titleOf(html) {
  const match = String(html || '').match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}

function textOf(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function single(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: 'This tool is for the account owner only.' };
  let current;
  try {
    current = new URL(String(args.url || '').trim());
  } catch {
    return { ok: false, error: 'A full URL starting with http:// or https:// is needed' };
  }
  if (!['http:', 'https:'].includes(current.protocol)) return { ok: false, error: 'The protocol must be http or https only.' };

  const method = String(args.method || 'GET').toUpperCase();
  let redirects = 0;
  const started = Date.now();
  while (true) {
    if (blockedHost(current.hostname)) {
      return { ok: false, error: `The address ${current.hostname} is internal or local, which this tool refuses.` };
    }
    const origin = current.origin;
    const jar = await loadJar();
    const headers = {
      'user-agent': 'RafiqBot/1.0 (+https://example.com)',
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    };
    const cookieHeader = Object.entries(jar[origin] || {}).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieHeader) headers.cookie = cookieHeader;
    let body;
    if (method === 'POST') {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(args.form || {}).toString();
    }
    let res;
    try {
      res = await fetch(current.href, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const message = String(err?.message || err).slice(0, 160);
      logger.error('web request failed', err, { source: 'tools.web_request', url: current.href, method });
      return { ok: false, attempted: true, url: current.href, method, error: `Request failed: ${message}`, ms: Date.now() - started };
    }
    await absorbCookies(origin, res.headers);
    logger.info('web request', { source: 'tools.web_request', url: current.href, method, status: res.status, ms: Date.now() - started });

    const location = res.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(res.status) && location && redirects < MAX_REDIRECTS) {
      redirects += 1;
      try {
        current = new URL(location, current);
      } catch {
        return { ok: false, attempted: true, status: res.status, url: current.href, error: 'The redirect in the response is not a valid address.' };
      }
      continue;
    }

    let raw = '';
    try {
      const buffer = await res.arrayBuffer();
      raw = Buffer.from(buffer.slice(0, MAX_BYTES)).toString('utf8');
    } catch {
      raw = '';
    }
    const after = await loadJar();
    const text = textOf(raw);
    return {
      ok: res.ok,
      attempted: true,
      status: res.status,
      url: current.href,
      method,
      redirects,
      title: titleOf(raw),
      forms: parseForms(raw),
      text: text.slice(0, 4000),
      bytes: raw.length,
      cookies: Object.keys(after[origin] || {}).length,
      ms: Date.now() - started,
    };
  }
}

// A form chain in one call: read the page, take the cookies and hidden fields,
// and send the POST straight away on the same session. The checksum on a portal like that
// breaks if the form and the POST come from two different sessions.
export async function webRequest(args = {}, ctx = {}) {
  // If there is a form and no method, this is a login: read the page and send the form in the same
  // call. That way the model does not have to remember to send submit_form.
  const wantsChain = args?.submit_form === true || (args?.form && !args?.method);
  if (!wantsChain) return single(args, ctx);
  const first = await single({ url: args.url, method: 'GET' }, ctx);
  if (!first?.ok) return { ...first, chain: [{ url: first?.url, status: first?.status ?? null, error: first?.error || null }] };
  const form = (first.forms || [])[0];
  if (!form) return { ...first, error: 'There is no form on this page to send.' };
  let action;
  try {
    action = new URL(form.action || first.url, first.url).href;
  } catch {
    return { ...first, error: 'The form action is not a valid address.' };
  }
  const body = {};
  for (const field of form.fields || []) body[field.name] = field.value ?? '';
  Object.assign(body, args.form || {});
  const second = await single({ url: action, method: 'POST', form: body }, ctx);
  return {
    ...second,
    action,
    chain: [
      { url: first.url, status: first.status, forms: (first.forms || []).length },
      { url: action, status: second?.status ?? null, error: second?.error || null },
    ],
  };
}
