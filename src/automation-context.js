// Scheduled-run context: the tools are told that an automation, not a human, is calling them, so
// only reading is allowed - anything that writes, sends or fetches outside content is refused.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export function runInAutomation(fn) {
    return store.run({ automation: true }, fn);
}

export function isAutomation() {
    return Boolean(store.getStore()?.automation);
}

// Reading only. No writing, no sending to anyone, no code, no links and no files fetched on command.
const READ_ONLY = new Map([
    ['notes', ['search']],
    ['manage', ['list']],
    ['log_expense', ['report']],
    ['daily_summary', ['*']],
    ['my_changes', ['*']],
  ]);

export function automationToolAllowed(name, args = {}) {
    const actions = READ_ONLY.get(String(name));
    if (!actions) return false;
    if (actions.includes('*')) return true;
    return actions.includes(String(args?.action || '').toLowerCase());
}
