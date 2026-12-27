import { logger } from '../logger.js';
import { webRequest } from './web-request.js';
import { vaultReady } from '../vault/crypto.js';
import {
  clearSecretCache,
  entrySecret,
  findEntry,
  listEntries,
  logUsage,
  normalizeSite,
  saveEntry,
} from '../vault/store.js';

const OWNER_ONLY_ERROR = 'This vault is for the account owner only.';
const LOCKED = 'The vault is locked: the encryption key (RAFIQ_VAULT_KEY) is not configured on the server.';
const SAVED_REPLY = 'Saved. It will not be shown again.';

// A password is never returned to the model or to the log - the tools return metadata only.
export async function vaultSave(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: OWNER_ONLY_ERROR };
  if (!vaultReady()) return { ok: false, error: LOCKED };
  const site = normalizeSite(args.site || args.domain || args.url);
  const username = String(args.username || args.user || '').trim().slice(0, 200);
  const password = String(args.password || args.secret || '');
  if (!site) return { ok: false, error: 'The site name or domain is needed.' };
  if (!password) return { ok: false, error: 'The password is needed in order to store it.' };
  const row = await saveEntry({
    userId: ctx.id,
    site,
    username,
    secret: password,
    notes: args.notes ? String(args.notes).slice(0, 500) : null,
  });
  clearSecretCache(ctx.id);
  logger.info('vault entry saved', { source: 'tools.vault_save', site, hasUsername: !!username, entry: row.id });
  return { ok: true, site: row.site, username: row.username, entry_id: row.id, message: SAVED_REPLY };
}

export async function vaultList(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: OWNER_ONLY_ERROR };
  if (!vaultReady()) return { ok: false, error: LOCKED };
  const rows = await listEntries(ctx.id);
  return {
    ok: true,
    count: rows.length,
    entries: rows.map((row) => ({
      site: row.site,
      username: row.username,
      notes: row.notes,
      last_used_at: row.last_used_at,
      use_count: row.use_count,
      created_at: row.created_at,
    })),
  };
}

// Direct fill: the password is decrypted inside the server and put into the form, and is never returned in the result.
export async function vaultFill(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: OWNER_ONLY_ERROR };
  if (!vaultReady()) return { ok: false, error: LOCKED };
  const target = String(args.url || args.site || '').trim();
  const site = normalizeSite(args.site || args.url);
  if (!site) return { ok: false, error: 'The site or link is needed.' };
  const row = await findEntry(ctx.id, site);
  if (!row) return { ok: false, error: `There is no saved entry for ${site}.` };

  const pageUrl = /^https?:\/\//i.test(target) ? target : `https://${row.site}`;
  const page = await webRequest({ url: pageUrl }, ctx);
  if (!page?.ok) {
    await logUsage({ entryId: row.id, userId: ctx.id, site: row.site, ok: false, reason: page?.error || page?.status });
    return { ...page, filled: null, error: page?.error || `The page returned ${page?.status}` };
  }
  const form = (page.forms || [])[0];
  const fields = form?.fields || [];
  const passField = fields.find((f) => /pass|pwd|secret/i.test(f.name || ''));
  const userField = fields.find((f) => /user|email|login|account|name/i.test(f.name || ''));
  if (!passField) {
    await logUsage({ entryId: row.id, userId: ctx.id, site: row.site, ok: false, reason: 'no password field' });
    return { ok: false, attempted: true, status: page.status, url: page.url, error: 'There is no password field in the form on this page.', filled: null };
  }
  const secret = await entrySecret(row);
  const body = {};
  if (userField && row.username) body[userField.name] = row.username;
  body[passField.name] = secret;
  Object.assign(body, args.extra || {});

  const out = await webRequest({ url: page.url || pageUrl, form: body }, ctx);
  const ok = !!out?.ok;
  await logUsage({ entryId: row.id, userId: ctx.id, site: row.site, ok, reason: ok ? null : out?.error || out?.status });
  clearSecretCache(ctx.id);

  const text = String(out?.text || '').split(secret).join('•••');
  return {
    ...out,
    text,
    forms: undefined,
    filled: { site: row.site, username: row.username, fields: [userField?.name || null, passField.name] },
  };
}

export async function vaultUsageLog(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: OWNER_ONLY_ERROR };
  const limit = Math.min(Number(args.limit) || 20, 100);
  const { query } = await import('../db.js');
  const { rows } = await query(
    'SELECT site, ok, reason, created_at FROM vault_usage WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
    [ctx.id, limit],
  );
  return { ok: true, count: rows.length, usage: rows };
}
