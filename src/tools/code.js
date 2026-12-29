// Running code in a sandbox outside Rafiq.
// Judge0 is used (the free community edition, no key): the code runs in their sandbox and never
// touches anything of ours. Rafiq itself never executes code, because the bot token and the
// database password live inside it.
import { config } from '../config.js';

// The language ids come from Judge0 CE. If the provider changes, this table is what changes.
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
  return `${value.slice(0, limit)}\n...[truncated, ${value.length - limit} characters left]`;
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
      error: `The language "${args.language}" is not supported. Available: ${supportedLanguages().join(', ')}`,
    };
  }

  const code = String(args.code || '');
  if (!code.trim()) return { ok: false, error: 'Code is needed (code).' };
  if (code.length > MAX_CODE) return { ok: false, error: `The code is longer than ${MAX_CODE} characters.` };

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
    return { ok: false, error: 'The runner is busy right now (request limit). Try again in a minute.' };
  }
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    return { ok: false, error: `Unreadable response from the runner: ${raw.slice(0, 200)}` };
  }
  if (!res.ok) {
    return { ok: false, error: `The runner refused (${res.status}): ${data.error || raw.slice(0, 200)}` };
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
