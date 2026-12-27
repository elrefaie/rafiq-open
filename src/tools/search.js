// Real web search through Tavily: 1000 credits a month free, and a basic search is one credit.
// Returns results (title, link, snippet) and a short answer if the provider gives one.
import { config } from '../config.js';

export async function webSearch({ query, maxResults = 5 } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: 'A search term is needed.' };
  const apiKey = config.search.tavilyKey;
  if (!apiKey) return { ok: false, error: 'Search is not set up (no Tavily key).' };

  const res = await fetch(`${config.search.baseUrl}/search`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: q,
      search_depth: 'basic',
      max_results: Math.max(1, Math.min(Number(maxResults) || 5, 8)),
      include_answer: true,
    }),
    signal: AbortSignal.timeout(45_000),
  });

  const raw = await res.text();
  if (!res.ok) {
    return { ok: false, error: `Search returned ${res.status}: ${raw.slice(0, 200)}` };
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'The search response was not readable.' };
  }

  const results = (data.results || []).map((item) => ({
    title: item.title || '',
    url: item.url || '',
    snippet: String(item.content || '').slice(0, 400),
  }));
  return { ok: true, query: q, answer: data.answer || '', results };
}

export function formatSearch({ answer, results = [] }) {
  const lines = [];
  if (answer) lines.push(answer, '');
  for (const item of results.slice(0, 5)) {
    lines.push(`• ${item.title}`, item.url);
    if (item.snippet) lines.push(item.snippet);
    lines.push('');
  }
  return lines.join('\n').trim();
}
