// Routing: every request goes to the best model for it, and if that one fails we switch to the next immediately.
// Every provider here is free and rate limited, so the idea is to spread the load and use each one
// where it is best instead of hanging on a single provider.
import { config } from '../config.js';
import { query } from '../db.js';
import { logger } from '../logger.js';
import { markFail, markOk, usableChain } from './health.js';
import * as gemini from './gemini.js';
import { createClient } from './openai.js';

const clients = {
  gemini: {
    name: 'gemini',
    ready: () => Boolean(config.llm.gemini.apiKey),
    complete: gemini.complete,
    transcribe: gemini.transcribe,
  },
  openai: createClient({ name: 'openai', ...config.llm.openai }),
  groq: createClient({ name: 'groq', ...config.llm.groq }),
  cloudflare: createClient({ name: 'cloudflare', ...config.llm.cloudflare }),
  githubModels: createClient({ name: 'github-models', ...config.llm.githubModels }),
  openrouter: createClient({ name: 'openrouter', ...config.llm.openrouter }),
  nvidia: createClient({ name: 'nvidia', ...config.llm.nvidia }),
};

// Preference order per request kind. The first is preferred; the rest are fallbacks if one returns 429 or an error.
const CHAINS = {
  // Media (image, PDF, audio) needs a provider that can see it
  vision: ['gemini', 'openrouter', 'groq', 'cloudflare', 'openai', 'githubModels'],
  // Code: Groq is the fastest and strongest on code among the free ones
  code: ['groq', 'nvidia', 'cloudflare', 'gemini', 'openrouter', 'openai', 'githubModels'],
  // Long text: Gemini has the largest context
  long: ['gemini', 'nvidia', 'groq', 'cloudflare', 'openrouter', 'openai', 'githubModels'],
  // Ordinary chat: the lightest and fastest
  chat: ['gemini', 'nvidia', 'groq', 'cloudflare', 'openrouter', 'openai', 'githubModels'],
};

// Approximate context limits per provider (in tokens). These numbers are not exact and do not have to be:
// the goal is not to send a large request to a small provider, take a 413 and waste a whole attempt
// and write a failure to the log every time.
const CONTEXT_LIMITS = {
  gemini: 200000,
  nvidia: 100000,
  openrouter: 60000,
  openai: 60000,
  githubModels: 30000,
  cloudflare: 20000,
  groq: 12000,
};

const DEFAULT_LIMIT = 12000;

export function contextLimitFor(name) {
  return CONTEXT_LIMITS[name] || DEFAULT_LIMIT;
}

// Estimate request size in tokens without a tokenizer: Arabic, English and code average
// under 4 characters per token, so we divide by 3 to keep the estimate conservative.
export function estimateTokens({ system = '', messages = [], tools = [] } = {}) {
  let chars = String(system || '').length;
  for (const message of messages) {
    chars += String(message?.content ?? '').length;
    if (message?.tool_calls) chars += JSON.stringify(message.tool_calls).length;
  }
  if (tools?.length) chars += JSON.stringify(tools).length;
  return Math.ceil(chars / 3);
}

const CODE_HINTS =
  /(code|coding|bug|error|debug|function|script|python|javascript|typescript|node|sql|regex|compile|stack ?trace)/i;

export function classify({ text = '', media = null }) {
  if (media?.parts?.length) return 'vision';
  const value = String(text || '');
  if (CODE_HINTS.test(value)) return 'code';
  if (value.length > 1200) return 'long';
  return 'chat';
}

export function chainFor(taskClass) {
  return (CHAINS[taskClass] || CHAINS.chat).filter((name) => clients[name]?.ready?.());
}

export function activeProviders() {
  return Object.keys(clients).filter((name) => clients[name]?.ready?.());
}

export function provider() {
  const chain = chainFor('chat');
  if (!chain.length) throw new Error('No model provider is configured.');
  return clients[chain[0]];
}

// Falling through to the next happens on temporary failures (429, 5xx, network) and on 413 too:
// a provider refused the request for its size, and another provider with a larger window can answer it.
// A 400 means the request itself is wrong, so resending it to another provider is pointless.
export function isRetryable(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 408 || status === 413 || status === 429 || status >= 500;
}

// Does this failure mean the provider itself is down (so we drop it from the rotation for a while)?
// A 413 is not the provider being down, so we do not add it to the down list.
export function marksProviderDown(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 408 || status === 429 || status >= 500;
}

// Per-attempt timeout. A slow provider must not hold up the reply: we cut it off and move to the next.
function attemptTimeout(taskClass) {
  if (taskClass === 'vision') return Math.round(config.llmHealth.attemptTimeoutMs * 2);
  if (taskClass === 'long') return Math.round(config.llmHealth.attemptTimeoutMs * 1.6);
  return config.llmHealth.attemptTimeoutMs;
}

function withTimeout(promise, ms, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} timeout after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

// Switch log: written to the database so it shows in /web/admin, and it never blocks the reply.
function recordEvent(provider, kind, error) {
  query('INSERT INTO provider_events (provider, kind, error) VALUES ($1, $2, $3)', [
    provider,
    kind,
    error ? String(error).slice(0, 300) : null,
  ]).catch(() => {});
}

const ALL_DOWN_REPLY =
  'Sorry, every model provider is busy right now (quotas or temporary outages). Try again in a little while, and if something is urgent say it in one line and I will try again.';

export async function complete({ system, messages, tools = [], media = null }) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const taskClass = classify({ text: lastUser?.content || '', media });
  const full = chainFor(taskClass);
  if (!full.length) throw new Error('No model provider is configured (no key).');

  // A provider that is down is dropped from the rotation and comes back by itself after the interval.
  const { chain: usable, down, allDown } = usableChain(full);
  if (down.length) {
    logger.info('model providers skipped', { source: 'llm.router', task_class: taskClass, skipped: down });
  }

  // Size filtering before sending: a provider whose window is smaller than the request is removed from the route
  // instead of sending, waiting for a 413, wasting an attempt and logging a failure every time.
  const estimate = estimateTokens({ system, messages, tools });
  let chain = usable.filter((name) => estimate <= contextLimitFor(name));
  const tooSmall = usable.filter((name) => estimate > contextLimitFor(name));
  if (tooSmall.length) {
    recordEvent(tooSmall[0], 'skip', `prompt ~${estimate} tokens > ${contextLimitFor(tooSmall[0])}`);
    logger.info('model providers skipped for size', {
      source: 'llm.router',
      task_class: taskClass,
      estimate,
      skipped: tooSmall,
    });
  }
  if (!chain.length) {
    // Every available provider has a smaller window than the request: we try the widest instead of failing.
    const widest = usable
      .slice()
      .sort((a, b) => contextLimitFor(b) - contextLimitFor(a))[0];
    if (widest) {
      chain = [widest];
      recordEvent(widest, 'switch', `widest context for ~${estimate} tokens`);
      logger.warn('all providers too small, trying widest', {
        source: 'llm.router',
        provider: widest,
        estimate,
        limit: contextLimitFor(widest),
      });
    }
  }

  let lastError = null;
  let tried = 0;
  for (const name of chain) {
    tried += 1;
    try {
      const result = await withTimeout(
        clients[name].complete({ system, messages, tools, media }),
        attemptTimeout(taskClass),
        name,
      );
      markOk(name);
      if (lastError) {
        // We moved from one provider to another: we log it so it shows in the admin panel.
        recordEvent(name, 'switch', `${lastError.provider || '?'} -> ${name}`);
        logger.warn('model provider switched', { source: 'llm.router', to: name, task_class: taskClass });
      }
      return { ...result, provider: name, taskClass, switched: Boolean(lastError) };
    } catch (err) {
      lastError = err;
      err.provider = name;
      const retryable = isRetryable(err);
      if (marksProviderDown(err)) markFail(name, err);
      recordEvent(name, 'fail', `${err.message || err}`);
      logger.warn('model provider failed', {
        source: 'llm.router',
        provider: name,
        task_class: taskClass,
        will_retry_elsewhere: retryable,
        error: String(err).slice(0, 200),
      });
      // A 400 means the request itself is wrong, so another provider will not help.
      if (!retryable) throw err;
    }
  }

  // Every provider failed: a clear reply instead of a hanging request or a raw error for the user.
  recordEvent('all', 'down', `tried ${tried} providers`);
  logger.error('all model providers failed', lastError, { source: 'llm.router', task_class: taskClass, all_down: Boolean(allDown) });
  return { text: ALL_DOWN_REPLY, toolCalls: [], provider: 'fallback', taskClass, fallback: true };
}

// Audio transcription: Gemini is primary because it handles Arabic dialects better,
// and Groq Whisper is the fallback if Gemini returns 429 or fails.
export async function transcribe(args) {
  const chain = ['gemini', 'groq'].filter((name) => clients[name]?.ready?.());
  if (!chain.length) throw new Error('Audio transcription needs a Gemini or Groq key.');
  let lastError = null;
  for (const name of chain) {
    try {
      const text = await clients[name].transcribe(args);
      if (name !== 'gemini') logger.warn('transcribe fell back', { provider: name });
      return text;
    } catch (err) {
      lastError = err;
      logger.warn('transcribe provider failed', { provider: name, error: String(err).slice(0, 200) });
    }
  }
  throw lastError || new Error('No provider could transcribe the audio.');
}
