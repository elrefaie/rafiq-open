import { whoIs } from '../people.js';

// The people tool: for the owner only, because it reads the owner's contacts and their notes about them.
export async function whoIsTool(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: 'The people tool is available to the account owner only.' };
  const term = String(args.name || args.person || args.query || '').trim();
  if (!term) return { ok: false, error: 'The person\'s name or number is needed.' };
  return whoIs(ctx.id, term);
}
