// Protecting the scheduler from a stuck tick: any await that never returns (network, provider, data)
// used to leave the tick hanging forever with the lock still held, so reminders, news and the summary
// stopped until the process restarted.

// Runs the function and returns { value }, { error } or { timedOut: true } after the period.
export function withTimeout(fn, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, Math.max(1, Number(ms) || 1));
    timer.unref?.();
    Promise.resolve()
      .then(fn)
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ value });
      })
      .catch((error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ error });
      });
  });
}

// The lock is old enough that it is released instead of waiting for a tick that is already done.
export function isStaleLock(since, now, limitMs) {
  const started = Number(since) || 0;
  if (!started) return false;
  const limit = Math.max(0, Number(limitMs) || 0);
  return Number(now) - started > limit;
}
