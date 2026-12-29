// People knowledge: who someone is, what their story is, and how to reach them.
// This data belongs to the account owner, and the tool that reads it is for the owner only.
import { query } from './db.js';
import { logger } from './logger.js';

const MAX_MATCHES = 6;

// Contacts are saved in Latin script while the owner may ask in another script. This map connects
// the two spellings of the same name so a search finds the contact.
const AR_TO_LATIN = {
  // Add your own name pairs here when contacts are saved in another script,
  // for example: 'name in one script': 'name in the other'.
};

function norm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+ ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

// Search words: the mapped spelling is added, and the rest is cleaned up.
function queryWords(term) {
  const words = norm(term).split(' ').filter(Boolean);
  const out = [];
  for (const word of words) {
    out.push(word);
    const mapped = AR_TO_LATIN[word];
    if (mapped) out.push(mapped);
  }
  return out;
}

function matchesName(nameNorm, words) {
  if (!words.length) return 0;
  let best = 0;
  for (const word of words) {
    if (word.length < 2) continue;
    const tokens = nameNorm.split(' ');
    for (const token of tokens) {
      if (token === word) best = Math.max(best, 70);
      else if (token.startsWith(word) && word.length >= 3) best = Math.max(best, 55);
      else if (word.length >= 4 && token.includes(word)) best = Math.max(best, 45);
    }
  }
  // Every word of the query must match for it to count as a full match
  const hits = words.filter((word) => word.length >= 3 && nameNorm.includes(word)).length;
  const needed = words.filter((word) => word.length >= 3).length;
  if (needed && hits >= needed) best = Math.max(best, 85);
  return best;
}

// Searches by name (full or partial) or by number, and returns every possibility
// so the model asks which one instead of choosing on its own.
export async function findPeople(userId, term) {
  const words = queryWords(term);
  const phone = digits(term);
  if (!words.length && phone.length < 4) return [];

  const { rows } = await query(
    `SELECT name, phone, who, relation, traits, notes, verdict, last_contact, style, bucket
       FROM people WHERE user_id = $1 ORDER BY id`,
    [userId],
  );

  const scored = [];
  for (const row of rows) {
    const nameNorm = norm(row.name);
    let score = matchesName(nameNorm, words);
    if (phone.length >= 6) {
      const rowPhone = digits(row.phone);
      if (rowPhone.includes(phone)) score = Math.max(score, 90);
    }
    if (score > 0) scored.push({ score, row });
  }

  scored.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
  return scored.slice(0, MAX_MATCHES).map((entry) => entry.row);
}

export async function whoIs(userId, term) {
  const matches = await findPeople(userId, term);
  if (!matches.length) {
    const { rows } = await query('SELECT count(*)::int AS c FROM people WHERE user_id = $1', [userId]);
    return {
      ok: true,
      found: false,
      total_known: rows[0]?.c || 0,
      message: 'Nobody by that name is in my knowledge. If the owner introduces them later I will know them.',
    };
  }
  const shaped = matches.map((row) => ({
    name: row.name,
    phone: row.phone || null,
    who: row.who || 'little information',
    relation: row.relation || null,
    traits: row.traits || null,
    notes: row.notes || null,
    verdict: row.verdict || null,
    last_contact: row.last_contact || null,
    style: row.style || null,
    bucket: row.bucket || null,
  }));
  logger.info('who_is lookup', { source: 'tools.who_is', matches: shaped.length, term_len: String(term || '').length });
  return {
    ok: true,
    found: true,
    count: shaped.length,
    ambiguous: shaped.length > 1,
    ask: shaped.length > 1 ? 'There is more than one person with that name - ask the owner which one and list the matches.' : null,
    people: shaped,
  };
}

export async function peopleCount(userId) {
  try {
    const { rows } = await query('SELECT count(*)::int AS c FROM people WHERE user_id = $1', [userId]);
    return rows[0]?.c || 0;
  } catch {
    return 0;
  }
}
