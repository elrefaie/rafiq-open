// تنفيذ كود في بيئة معزولة برّه رفيق.
// بنستخدم Judge0 (النسخة المجتمعية المجانية، من غير مفتاح): الكود بيتشغّل
// عندهم في sandbox، ومش بيلمس أي حاجة عندنا. رفيق نفسه ما بينفّذش كود أبداً،
// لأن جواه توكن البوت وباسورد الداتابيز.
import { config } from '../config.js';

// أرقام اللغات من Judge0 CE. لو غيّرنا المزوّد، الجدول ده هو اللي يتغير.
const LANGUAGES = {
  python: { id: 71, label: 'Python 3.8' },
  python3: { id: 71, label: 'Python 3.8' },
  javascript: { id: 63, label: 'Node 12' },
  node: { id: 63, label: 'Node 12' },
  js: { id: 63, label: 'Node 12' },
  typescript: { id: 74, label: 'TypeScript 3.7' },
  java: { id: 62, label: 'Java 13' },
  c: { id: 50, label: 'C GCC 9' },
  cpp: { id: 54, label: 'C++ GCC 9' },
  'c++': { id: 54, label: 'C++ GCC 9' },
  go: { id: 60, label: 'Go 1.13' },
  ruby: { id: 72, label: 'Ruby 2.7' },
  php: { id: 68, label: 'PHP 7.4' },
  bash: { id: 46, label: 'Bash 5' },
  sh: { id: 46, label: 'Bash 5' },
};

const MAX_CODE = 20_000;
const MAX_OUT = 4000;

function clip(text, limit = MAX_OUT) {
  const value = String(text ?? '');
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n…[اتقص، الباقي ${value.length - limit} حرف]`;
}

export function supportedLanguages() {
  return [...new Set(Object.values(LANGUAGES).map((l) => l.label))];
}

export async function codeTool(args = {}) {
  const key = String(args.language || 'python').toLowerCase().trim();
  const language = LANGUAGES[key];
  if (!language) {
    return {
      ok: false,
      error: `اللغة "${args.language}" مش مدعومة. المتاح: ${supportedLanguages().join('، ')}`,
    };
  }

  const code = String(args.code || '');
  if (!code.trim()) return { ok: false, error: 'محتاج كود (code).' };
  if (code.length > MAX_CODE) return { ok: false, error: `الكود أطول من ${MAX_CODE} حرف.` };

  const url = `${config.codeApiUrl}/submissions?base64_encoded=false&wait=true`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      language_id: language.id,
      source_code: code,
      stdin: String(args.stdin || ''),
    }),
    signal: AbortSignal.timeout(config.codeTimeoutMs),
  });

  if (res.status === 429) {
    return { ok: false, error: 'خدمة التشغيل مشغولة دلوقتي (حد الطلبات). جرب بعد دقيقة.' };
  }
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    return { ok: false, error: `رد غير مفهوم من خدمة التشغيل: ${raw.slice(0, 200)}` };
  }
  if (!res.ok) {
    return { ok: false, error: `خدمة التشغيل رفضت (${res.status}): ${data.error || raw.slice(0, 200)}` };
  }

  const status = data.status?.description || 'unknown';
  return {
    ok: status === 'Accepted',
    language: language.label,
    status,
    stdout: clip(data.stdout),
    stderr: clip(data.stderr),
    compile_output: clip(data.compile_output),
    time_seconds: data.time || null,
    memory_kb: data.memory || null,
  };
}
