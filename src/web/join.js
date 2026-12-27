// Public signup (/join): a new account is created as pending and only gets in once the
// owner approves it from /web/admin. Everything here is pure functions so it can be tested
// without a server: name and username cleanup, password strength, the bot trap, and rate limits.

export const JOIN_RULES = {
  minPassword: 10,
  maxPassword: 200,
  minName: 2,
  maxName: 60,
  windowMs: 60 * 60 * 1000,
  maxPerWindow: 5,
};

// Bot check: the hidden field must stay empty, and the form must take at least a second.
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

// Password: at least ten characters, with a letter and a digit, and not the username or the name.
export function passwordProblem(password, username = '', name = '') {
  const value = String(password || '');
  if (value.length < JOIN_RULES.minPassword) return 'Password too short: at least ten characters.';
  if (value.length > JOIN_RULES.maxPassword) return 'Password too long.';
  if (!/[A-Za-z\u0600-\u06FF]/.test(value) || !/[0-9]/.test(value)) {
    return 'Password needs both letters and digits.';
  }
  const lower = value.toLowerCase();
  if (lower === String(username).toLowerCase() || lower === String(name).toLowerCase()) {
    return 'Password must not be the same as the name.';
  }
  return '';
}

// Returns { ok, error, values }. Nothing touches the database here.
export function checkSignup({ name, username, password, confirm, trap, elapsedMs, now = Date.now() } = {}) {
  const values = { name: cleanName(name), username: cleanUsername(username) };
  if (String(trap || '').trim() !== '') return { ok: false, error: 'Request rejected.', values, bot: true };
  if (Number(elapsedMs) >= 0 && Number(elapsedMs) < MIN_FORM_MS) {
    return { ok: false, error: 'Request rejected.', values, bot: true };
  }
  if (values.name.length < JOIN_RULES.minName) return { ok: false, error: 'Enter your name (at least two characters).', values };
  if (!values.username) return { ok: false, error: 'Username: lowercase letters, digits and _ only, between 3 and 20 characters.', values };
  const problem = passwordProblem(password, values.username, values.name);
  if (problem) return { ok: false, error: problem, values };
  if (String(password) !== String(confirm || '')) return { ok: false, error: 'The two passwords do not match.', values };
  return { ok: true, error: '', values, now };
}