// صحة المزوّدين: كل مزوّد ليه حالة من نتيجة النداء الفعلية، مش من إعدادات.
// ٣ فشلات ورا بعض (429/5xx/شبكة/تايم آوت) بتخرّجه من الدورة لمدة محددة،
// وبيرجع لوحده بعدها. الحالة في الذاكرة: لو الخدمة عملت restart بتبدأ نضيفة،
// وده مقبول لأن أول نداء هو اللي بيحدد الحالة من جديد.
import { config } from '../config.js';

export const MAX_FAILURES = 3;

const state = new Map();

function entry(name) {
  if (!state.has(name)) {
    state.set(name, { failures: 0, downUntil: 0, lastError: '', lastOkAt: null, lastFailAt: null });
  }
  return state.get(name);
}

// واقع = عدّى عليه ٣ فشلات والوقت لسه ما خلصش. بعد المدة بيرجع لوحده.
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

// السلسلة بعد شيل اللي واقع. لو كلهم واقعين، بنرجّع السلسلة زي ما هي عشان
// نجرب برضه: أفضل من إننا نقول للمستخدم مفيش حد متاح وإحنا ممكن ننجح.
export function usableChain(chain, now = Date.now()) {
  const usable = chain.filter((name) => !isDown(name, now));
  const down = chain.filter((name) => isDown(name, now));
  return usable.length ? { chain: usable, down } : { chain, down, allDown: true };
}
