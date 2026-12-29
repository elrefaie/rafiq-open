// Provider health: each provider's state comes from real call results, not from settings.
// Three failures in a row (429/5xx/network/timeout) take it out of the rotation for a set period,
// and it comes back on its own afterwards. The state is in memory: after a restart it starts clean,
// which is acceptable because the first call sets the state again.
import { config } from '../config.js';

export const MAX_FAILURES = 3;

const state = new Map();

function entry(name) {
  if (!state.has(name)) {
    state.set(name, { failures: 0, downUntil: 0, lastError: '', lastOkAt: null, lastFailAt: null });
  }
  return state.get(name);
}

// Down = three failures have passed and the period has not ended. After it, it returns on its own.
export function isDown(name, now = Date.now()) {
  const item = entry(name);
  if (!item.downUntil) return false;
  if (now >= item.downUntil) {
    item.downUntil = 0;
    item.failures = 0;
    return false;
  }
  return true;
}

export function markOk(name, now = Date.now()) {
  const item = entry(name);
  item.failures = 0;
  item.downUntil = 0;
  item.lastError = '';
  item.lastOkAt = now;
}

export function markFail(name, error, now = Date.now()) {
  const item = entry(name);
  item.failures += 1;
  item.lastError = String(error?.message || error).slice(0, 200);
  item.lastFailAt = now;
  if (item.failures >= MAX_FAILURES) {
    item.downUntil = now + config.llmHealth.cooldownMinutes * 60_000;
  }
  return { failures: item.failures, downUntil: item.downUntil };
}

export function snapshot() {
  const now = Date.now();
  return [...state.entries()].map(([name, item]) => {
    const down = isDown(name, now);
    return {
      name, down, failures: item.failures, lastOkAt: item.lastOkAt,
      downUntil: item.downUntil ? new Date(item.downUntil).toISOString() : null,
      lastError: item.lastError,
    };
  });
}

export function reset() {
  state.clear();
}

// The chain after removing what is down. If they are all down, the chain is returned as it is so a
// call is still tried: better than telling the user nobody is available when it might work.
export function usableChain(chain, now = Date.now()) {
  const usable = chain.filter((name) => !isDown(name, now));
  const down = chain.filter((name) => isDown(name, now));
  return usable.length ? { chain: usable, down } : { chain, down, allDown: true };
}
