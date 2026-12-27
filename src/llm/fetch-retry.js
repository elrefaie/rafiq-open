// A JSON POST with retries for transient states (429/503/5xx).
// Gemini's free tier rejects concurrent requests with 429, so without this any quick reply after
// another one fails.
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export async function postJson(url, { headers = {}, body, timeoutMs = 60_000 } = {}, { retries = 2 } = {}) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text();
    if (res.ok) return { ok: true, status: res.status, raw };
    last = { ok: false, status: res.status, raw };
    if (!RETRYABLE.has(res.status) || attempt === retries) return last;

    const retryAfter = Number(res.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 8000)));
  }
  return last;
}
