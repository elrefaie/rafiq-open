// Scrubbing passwords out of text before it is stored in messages.
// No imports here on purpose: db.js imports this, and importing db.js back would be a cycle.
const KEYWORD = /(password|passcode|pass phrase)/i;

// Removes the last secret-looking token on any line that contains a password keyword.
export function scrubText(text) {
  if (typeof text !== 'string' || !KEYWORD.test(text)) return text;
  return text
    .split('\n')
    .map((line) => {
      if (!KEYWORD.test(line)) return line;
      const parts = line.split(/\s+/);
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const token = parts[i].replace(/[.,;:"'()]/g, '');
        if (KEYWORD.test(token)) continue;
        if (token.length >= 5 && /[0-9!@#$%^&*_\-+=?]/.test(token)) {
          const copy = [...parts];
          copy[i] = '•••';
          return copy.join(' ');
        }
      }
      return line;
    })
    .join('\n');
}

// Replaces any known secret in full, even if the user wrote it in another context.
export function scrubKnown(text, secrets = []) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    if (out.includes(secret)) out = out.split(secret).join('•••');
  }
  return out;
}
