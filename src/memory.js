// Semantic memory: messages, notes and facts become vectors in pgvector, and for every message
// the nearest items are fetched and put in the prompt. If pgvector is not available (like the test
// environment) every function returns empty quietly instead of failing the reply.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

let available = null;
let cachedModel = null;
let searchFailureLogged = false;

export async function vectorAvailable() {
  if (available !== null) return available;
  try {
    const { rows } = await query("SELECT to_regclass('public.memory_chunks') AS t");
    available = Boolean(rows[0]?.t);
  } catch {
    available = false;
  }
  if (!available) logger.info('pgvector is not available, semantic memory is off', { source: 'memory' });
  return available;
}

// Tests use this function to reset the stored state.
export function resetMemoryState() {
  available = null;
  cachedModel = null;
  searchFailureLogged = false;
}

export function chunkText(text, max = 700) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return [];
  if (value.length <= max) return [value];
  const chunks = [];
  for (let i = 0; i < value.length; i += max) chunks.push(value.slice(i, i + max));
  return chunks;
}

export async function resolveEmbedModel() {
  if (config.embedding.model) return config.embedding.model;
  if (cachedModel) return cachedModel;
  const { apiKey, baseUrl } = config.llm.gemini;
  const res = await fetch(`${baseUrl}/models?pageSize=200`, {
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Gemini models ${res.status}: ${raw.slice(0, 200)}`);
  const list = JSON.parse(raw)?.models || [];
  const names = list
    .filter((m) => (m.supportedGenerationMethods || []).includes('embedContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''));
  if (!names.length) throw new Error('No embeddings model on this Gemini account');
  // gemini-embedding-001 is the newest; text-embedding-004 is cheaper and a good fallback.
  cachedModel = names.find((n) => n.includes('gemini-embedding')) || names[0];
  logger.info('embed model resolved', { source: 'memory', model: cachedModel });
  return cachedModel;
}

export async function embedText(text) {
  const { apiKey, baseUrl } = config.llm.gemini;
  if (!apiKey) throw new Error('No Gemini key for embeddings');
  const model = await resolveEmbedModel();
  const body = {
    model: `models/${model}`,
    content: { parts: [{ text: String(text).slice(0, 4000) }] },
    outputDimensionality: config.embedding.dim,
  };
  const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:embedContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Gemini embed ${res.status}: ${raw.slice(0, 300)}`);
  const values = JSON.parse(raw)?.embedding?.values;
  if (!Array.isArray(values) || !values.length) throw new Error('Gemini returned no embedding');
  if (values.length !== config.embedding.dim) {
    throw new Error(`Embedding dimension ${values.length} is not ${config.embedding.dim}`);
  }
  return values;
}

function toVectorLiteral(values) {
  return `[${values.map((v) => Number(v).toFixed(6)).join(',')}]`;
}

// Record one chunk. The same source with the same reference is not recorded twice.
export async function indexChunk({ userId, source, refId, content }) {
  if (!(await vectorAvailable())) return false;
  const pieces = chunkText(content);
  if (!pieces.length) return false;
  let stored = 0;
  for (const [i, piece] of pieces.entries()) {
    try {
      const embedding = await embedText(piece);
      await query(
        `INSERT INTO memory_chunks (user_id, source, ref_id, content, embedding)
         VALUES ($1,$2,$3,$4,$5::vector)
         ON CONFLICT (user_id, source, ref_id) DO NOTHING`,
        [userId, source, `${refId}#${i}`, piece, toVectorLiteral(embedding)],
      );
      stored += 1;
    } catch (err) {
      logger.warn('index chunk failed', err, { source: 'memory.indexChunk', source_type: source });
      break;
    }
  }
  return stored > 0;
}

export async function searchMemory(userId, text, k = 5) {
  if (!(await vectorAvailable())) return [];
  const queryText = String(text || '').trim();
  if (queryText.length < 4) return [];
  try {
    const embedding = await embedText(queryText);
    const { rows } = await query(
      `SELECT content, source, 1 - (embedding <=> $2::vector) AS score
         FROM memory_chunks
        WHERE user_id = $1 AND embedding IS NOT NULL
        ORDER BY embedding <=> $2::vector
        LIMIT $3`,
      [userId, toVectorLiteral(embedding), k],
    );
    // The threshold was lowered: 0.55 was throwing away useful results, and memory matters more than extra precision.
    return rows.filter((row) => Number(row.score) > 0.35);
  } catch (err) {
    // Only the first failure is written to error_log (not every message) so the real cause can be
    // found in /web/admin instead of memory failing silently.
    if (!searchFailureLogged) {
      searchFailureLogged = true;
      logger.error('memory search failed', err, { source: 'memory_search_failed' });
    } else {
      logger.warn('memory search failed', err, { source: 'memory_search_failed' });
    }
    return [];
  }
}

// Index what already exists: notes and facts written before pgvector was switched on.
// Called once per user per run, and it does not touch what is already indexed.
export async function backfillUser(userId, { limit = 40 } = {}) {
  if (!(await vectorAvailable())) return { indexed: 0, skipped: 'no pgvector' };
  let indexed = 0;
  try {
    const notes = await query(
      `SELECT n.id, n.title, n.body
         FROM notes n
         LEFT JOIN memory_chunks m
           ON m.user_id = n.user_id AND m.source = 'note' AND m.ref_id LIKE n.id || '#%'
        WHERE n.user_id = $1 AND m.id IS NULL
        ORDER BY n.id DESC
        LIMIT $2`,
      [userId, limit],
    );
    for (const row of notes.rows) {
      if (await indexChunk({ userId, source: 'note', refId: String(row.id), content: `${row.title}\n${row.body}` })) indexed += 1;
    }
    const facts = await query(
      `SELECT f.id, f.fact
         FROM facts f
         LEFT JOIN memory_chunks m
           ON m.user_id = f.user_id AND m.source = 'fact' AND m.ref_id LIKE f.id || '#%'
        WHERE f.user_id = $1 AND f.active = true AND m.id IS NULL
        ORDER BY f.id DESC
        LIMIT $2`,
      [userId, limit],
    );
    for (const row of facts.rows) {
      if (await indexChunk({ userId, source: 'fact', refId: String(row.id), content: row.fact })) indexed += 1;
    }
  } catch (err) {
    logger.warn('memory backfill failed', err, { source: 'memory.backfill' });
  }
  if (indexed) logger.info('memory backfilled', { source: 'memory', user_id: userId, indexed });
  return { indexed };
}

// Keyword fallback: if the semantic search returns nothing (or the embeddings failed), the nearest
// messages and notes containing words from the user's own text are fetched. That keeps memory
// working even when the embeddings provider is slow or the threshold is not met.
export async function keywordRecall(userId, text, k = 3) {
  const words = String(text || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3)
    .slice(0, 5);
  if (!words.length) return [];
  try {
    const { rows } = await query(
      `SELECT content FROM messages
        WHERE user_id = $1 AND role IN ('user','assistant') AND content <> ''
        ORDER BY id DESC LIMIT 200`,
      [userId],
    );
    const hits = [];
    for (const row of rows) {
      const value = String(row.content || '').toLowerCase();
      if (words.some((word) => value.includes(word))) {
        hits.push({ content: String(row.content).slice(0, 400), source: 'message' });
        if (hits.length >= k) break;
      }
    }
    if (hits.length < k) {
      const { rows: notes } = await query(
        `SELECT title, body FROM notes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId],
      );
      for (const note of notes) {
        const value = `${note.title} ${note.body}`.toLowerCase();
        if (words.some((word) => value.includes(word))) {
          hits.push({ content: `${note.title}: ${String(note.body).slice(0, 300)}`, source: 'note' });
          if (hits.length >= k) break;
        }
      }
    }
    return hits;
  } catch (err) {
    logger.warn('keyword recall failed', err, { source: 'memory.keywordRecall' });
    return [];
  }
}

// The interface the agent calls: semantic first, keywords if nothing was found.
export async function recallMemory(userId, text, k = 5) {
  const semantic = await searchMemory(userId, text, k);
  if (semantic.length >= k) return semantic;
  const keywords = await keywordRecall(userId, text, k - semantic.length);
  return [...new Map([...semantic, ...keywords].map((row) => [String(row.content || '').trim().slice(0, 120), row])).values()];
}

export function memoryBlock(rows = []) {
  if (!rows.length) return '';
  const lines = rows.map((row) => `- ${row.content}`);
  return `\n\nThings from your owner's earlier messages that may be relevant (do not say you remember them, just use them if useful):\n${lines.join('\n')}`;
}
