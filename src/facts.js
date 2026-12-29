// Fact memory: "remember that work starts at 9" is saved as a fact with a date.
// If the same fact is said differently, the old one is updated instead of duplicated, and the
// creation date and last update date are kept so it is clear when it changed.
import { query } from './db.js';
import { indexChunk } from './memory.js';

const MAX_FACTS = 40; // the most facts that go into the prompt
const MAX_CHARS = 300;

// Simple normalization for comparison: no diacritics, no punctuation and no extra spaces.
export function normalizeFact(value) {
  return String(value || '')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[.,!?;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Simple word overlap: if half the words are shared, it is the same fact.
export function similarFacts(a, b) {
  const wordsA = new Set(normalizeFact(a).split(' ').filter((w) => w.length > 2));
  const wordsB = new Set(normalizeFact(b).split(' ').filter((w) => w.length > 2));
  if (!wordsA.size || !wordsB.size) return false;
  let shared = 0;
  for (const word of wordsA) if (wordsB.has(word)) shared += 1;
  return shared / Math.min(wordsA.size, wordsB.size) >= 0.7;
}

export async function rememberFact(userId, fact) {
  const text = String(fact || '').trim().slice(0, MAX_CHARS);
  if (!text) return { ok: false, error: 'The fact is empty.' };

  const { rows: existing } = await query(
    "SELECT id, fact FROM facts WHERE user_id = $1 AND active = true ORDER BY id DESC LIMIT 200",
    [userId],
  );
  const match = existing.find((row) => similarFacts(row.fact, text));

  if (match) {
    if (normalizeFact(match.fact) === normalizeFact(text)) {
      return { ok: true, id: match.id, fact: match.fact, updated: false };
    }
    const { rows } = await query(
      'UPDATE facts SET fact = $2, updated_at = now() WHERE id = $1 AND user_id = $3 RETURNING id, fact',
      [match.id, text, userId],
    );
    indexChunk({ userId, source: 'fact', refId: String(rows[0].id), content: rows[0].fact }).catch(() => {});
    return { ok: true, id: rows[0].id, fact: rows[0].fact, updated: true };
  }

  const { rows } = await query(
    'INSERT INTO facts (user_id, fact) VALUES ($1, $2) RETURNING id, fact',
    [userId, text],
  );
  indexChunk({ userId, source: 'fact', refId: String(rows[0].id), content: rows[0].fact }).catch(() => {});
  return { ok: true, id: rows[0].id, fact: rows[0].fact, updated: false };
}

export async function forgetFact(userId, fact) {
  const text = String(fact || '').trim();
  const { rows } = await query(
    "UPDATE facts SET active = false, updated_at = now() WHERE user_id = $1 AND active = true AND fact ILIKE $2 RETURNING id",
    [userId, `%${text}%`],
  );
  return rows.length;
}

export async function listFacts(userId, limit = MAX_FACTS) {
  const { rows } = await query(
    'SELECT fact, created_at, updated_at FROM facts WHERE user_id = $1 AND active = true ORDER BY updated_at DESC LIMIT $2',
    [userId, Math.min(limit, MAX_FACTS)],
  );
  return rows;
}

// Injected into the prompt, so the model sees the facts before any reply.
export async function factsBlock(userId) {
  const facts = await listFacts(userId);
  if (!facts.length) return '';
  const lines = facts.map((row) => `- ${row.fact}`);
  return `\n\nSaved facts about your owner (use them, and update any that have changed):\n${lines.join('\n')}`;
}
