// تنظيف النص من الباسوردات قبل ما يتخزن في messages.
// مفيش imports هنا عن قصد: db.js بيستوردها، ولو استوردت db.js تبقى دورة.
const KEYWORD = /(باسورد|باسوورد|password|passcode|كلمة\s*السر|كلمه\s*السر)/i;

// بيمسح آخر توكن شكله سر في أي سطر فيه كلمة باسورد.
export function scrubText(text) {
  if (typeof text !== 'string' || !KEYWORD.test(text)) return text;
  return text
    .split('\n')
    .map((line) => {
      if (!KEYWORD.test(line)) return line;
      const parts = line.split(/\s+/);
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const token = parts[i].replace(/[،,.؛;:"'()]/g, '');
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

// بيستبدل أي سر معروف بالكامل، حتى لو المستخدم كتبه في سياق تاني.
export function scrubKnown(text, secrets = []) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    if (out.includes(secret)) out = out.split(secret).join('•••');
  }
  return out;
}
