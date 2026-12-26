import { config } from '../config.js';
import { query } from '../db.js';
import { vectorAvailable } from '../memory.js';
import { chainFor, activeProviders } from '../llm/index.js';
import { snapshot } from '../llm/health.js';

// Only use the results already available to this process. Opening the page
// should not call a model, synthesize audio, or use a provider's quota.
export async function buildWebStatus(userId) {
  const started = Date.now();
  let database = { state: 'down', latencyMs: null };
  try {
    await query('SELECT 1');
    database = { state: 'ready', latencyMs: Date.now() - started };
  } catch { /* Either the database or the connection is unavailable. */ }

  const health = new Map(snapshot().map(row => [row.name, row]));
  const stateFor = name => {
    const info = health.get(name);
    if (info?.down) return 'paused';
    if (info?.failures) return 'degraded';
    return info?.lastOkAt != null ? 'ready' : 'unknown';
  };
  const providers = activeProviders().map(name => ({ name, state: stateFor(name) }));
  const preferred = chainFor('chat').find(name => stateFor(name) !== 'paused');
  const preferredModel = preferred ? config.llm[preferred]?.models?.[0] || config.llm[preferred]?.model || null : null;

  const [vector, voiceCheck, recent] = database.state === 'ready' ? await Promise.all([
    vectorAvailable().catch(() => null),
    query("SELECT value FROM settings WHERE key = 'tts_selftest'").then(({ rows }) => {
      try { return JSON.parse(rows[0]?.value || 'null'); } catch { return null; }
    }).catch(() => null),
    query("SELECT created_at FROM messages WHERE user_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 1", [userId])
      .then(({ rows }) => ({ known: true, at: rows[0]?.created_at || null })).catch(() => ({ known: false, at: null })),
  ]) : [null, null, { known: false, at: null }];

  const memory = !config.llm.gemini.apiKey ? 'disabled' : vector === true ? 'configured' : vector === false ? 'disabled' : 'unknown';
  const voice = !config.llm.gemini.apiKey ? 'disabled'
    : !voiceCheck ? 'unknown'
      : voiceCheck.synthesis === true ? 'ready'
        : voiceCheck.synthesis === false || !voiceCheck.ffmpeg || !voiceCheck.model ? 'degraded' : 'configured';
  // Explicit fields only. Never include credentials, raw provider errors,
  // message text, connection strings, or diagnostics belonging to another user.
  return {
    chatModel: { provider: preferred || null, model: preferredModel, state: preferred ? stateFor(preferred) : 'unavailable' },
    providers,
    database,
    memory: { state: memory },
    voice: { state: voice, model: voiceCheck?.model || null, checkedAt: voiceCheck?.at || null },
    activity: recent,
  };
}
