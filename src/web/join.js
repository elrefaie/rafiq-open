// التسجيل العام (/join): حساب جديد بيتعمل بحالة pending، ومش بيدخل غير لما
// المالك يوافق عليه من /web/admin. الحاجات اللي هنا كلها دوال نقية عشان تتست
// من غير سيرفر: تنظيف الاسم/اليوزر، قوة الباسورد، مصيدة البوتات، وحد المحاولات.

export const JOIN_RULES = {
  minPassword: 10,
  maxPassword: 200,
  minName: 2,
  maxName: 60,
  windowMs: 60 * 60 * 1000,
  maxPerWindow: 5,
};

// الرد على البوت: الحقل المخفي لازم يفضل فاضي، والفورم لازم ياخد ثانية على الأقل.
export const MIN_FORM_MS = 1200;

const attempts = new Map(); // ip -> [timestamps]

export function resetJoinAttempts() {
  attempts.clear();
}

export function joinRateLimited(ip, now = Date.now()) {
  const key = String(ip || 'unknown');
  const list = (attempts.get(key) || []).filter((ts) => now - ts < JOIN_RULES.windowMs);
  attempts.set(key, list);
  return list.length >= JOIN_RULES.maxPerWindow;
}

export function recordJoinAttempt(ip, now = Date.now()) {
  const key = String(ip || 'unknown');
  const list = (attempts.get(key) || []).filter((ts) => now - ts < JOIN_RULES.windowMs);
  list.push(now);
  attempts.set(key, list);
}

export function cleanName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, JOIN_RULES.maxName);
}

export function cleanUsername(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/^@+/, '');
  if (!/^[a-z0-9._]{3,20}$/.test(value)) return '';
  return value;
}

// الباسورد: عشر حروف على الأقل، فيهم حرف ورقم، ومش هو اليوزر ولا الاسم.
export function passwordProblem(password, username = '', name = '') {
  const value = String(password || '');
  if (value.length < JOIN_RULES.minPassword) return 'الباسورد قصير: عشر حروف على الأقل.';
  if (value.length > JOIN_RULES.maxPassword) return 'الباسورد طويل زيادة.';
  if (!/[A-Za-z\u0600-\u06FF]/.test(value) || !/[0-9]/.test(value)) {
    return 'الباسورد لازم يكون فيه حروف وأرقام.';
  }
  const lower = value.toLowerCase();
  if (lower === String(username).toLowerCase() || lower === String(name).toLowerCase()) {
    return 'الباسورد مش يكون نفس الاسم.';
  }
  return '';
}

// بيرجع { ok, error, values }. مفيش أي لمس للداتابيز هنا.
export function checkSignup({ name, username, password, confirm, trap, elapsedMs, now = Date.now() } = {}) {
  const values = { name: cleanName(name), username: cleanUsername(username) };
  if (String(trap || '').trim() !== '') return { ok: false, error: 'الطلب مرفوض.', values, bot: true };
  if (Number(elapsedMs) >= 0 && Number(elapsedMs) < MIN_FORM_MS) {
    return { ok: false, error: 'الطلب مرفوض.', values, bot: true };
  }
  if (values.name.length < JOIN_RULES.minName) return { ok: false, error: 'اكتب اسمك (حرفين على الأقل).', values };
  if (!values.username) return { ok: false, error: 'اليوزر: حروف إنجليزي صغيرة وأرقام و _ . بين ٣ و ٢٠ حرف.', values };
  const problem = passwordProblem(password, values.username, values.name);
  if (problem) return { ok: false, error: problem, values };
  if (String(password) !== String(confirm || '')) return { ok: false, error: 'الباسوردين مش زي بعض.', values };
  return { ok: true, error: '', values, now };
}
