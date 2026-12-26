// حماية السكيچولر من التيك المعلّق: أي await مابيرجعش (شبكة، مزوّد، داتا)
// كان بيخلي التيك يعلّق للأبد، والقفل يفضل مقفول، فالتذكيرات والخبر والملخص
// مابيشتغلوش تاني لحد ما العملية تعيد التشغيل.

// بينفّذ الدالة وبيرجّع { value } أو { error } أو { timedOut: true } بعد المدة.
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

// القفل بقى قديم لدرجة إننا نفكّه بدل ما نستنى تيك خلص خلاص.
export function isStaleLock(since, now, limitMs) {
  const started = Number(since) || 0;
  if (!started) return false;
  const limit = Math.max(0, Number(limitMs) || 0);
  return Number(now) - started > limit;
}
