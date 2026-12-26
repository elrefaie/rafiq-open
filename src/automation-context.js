// سياق التشغيل المجدول: بنعلّم الأدوات إن اللي بينادي عليها أوتوميشن مش إنسان،
// فمسموح له بالقراءة بس — أي حاجة بتكتب أو بتبعت أو بتجيب محتوى من بره ممنوعة.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export function runInAutomation(fn) {
    return store.run({ automation: true }, fn);
}

export function isAutomation() {
    return Boolean(store.getStore()?.automation);
}

// القراءة بس. مفيش كتابة، مفيش إرسال لحد، مفيش كود، مفيش لينكات ولا ملفات بتيجي بأوامر.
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
