// أداة إرسال ملف للمستخدم على تليجرام. الحدود مفروضة هنا في الكود:
// امتدادات مسموحة بس، حجم أقصى ٤٥ ميجا، والملف لازم يكون جوه مجلد الـoutbox
// بتاع رفيق — مش أي مسار على السيرفر (عشان مايبعتش .env أو ملفات النظام).
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { sendDocument } from '../telegram-api.js';

export const MAX_BYTES = 45 * 1024 * 1024;

const ALLOWED = new Set(['pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'json', 'png', 'jpg', 'jpeg', 'zip']);
// أي حاجة بتتنفذ أو بتتحمّل ككود: مرفوضة حتى لو الامتداد شبه مسموح.
const BLOCKED = new Set(['exe', 'bat', 'sh', 'js', 'mjs', 'cjs', 'apk', 'cmd', 'ps1', 'dll', 'so', 'jar', 'msi', 'vbs', 'py', 'php', 'pl', 'rb', 'com', 'scr', 'html', 'htm', 'svg']);

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  zip: 'application/zip',
};

export function outboxRoot() {
  return join(tmpdir(), 'rafiq-outbox');
}

export function checkExtension(name) {
  const ext = extname(String(name || '')).replace('.', '').toLowerCase();
  if (!ext) return { ok: false, error: 'الملف لازم يكون له امتداد واضح.' };
  if (BLOCKED.has(ext)) return { ok: false, error: `امتداد .${ext} ممنوع (ملفات تنفيذية أو كود).` };
  if (!ALLOWED.has(ext)) {
    return { ok: false, error: `امتداد .${ext} مش مسموح. المسموح: ${[...ALLOWED].join(', ')}` };
  }
  return { ok: true, ext };
}

// مسار آمن: لازم يكون جوه outbox، وبنستخدم realpath عشان مايتلعبش عليه بـ..
export async function resolveOutboxPath(input) {
  const root = await realpath(outboxRoot()).catch(() => null);
  if (!root) return { ok: false, error: 'مجلد الملفات المؤقت مش موجود.' };
  const target = await realpath(resolve(String(input || ''))).catch(() => null);
  if (!target) return { ok: false, error: 'الملف مش موجود.' };
  if (target !== root && !target.startsWith(root + sep)) {
    return { ok: false, error: 'المسار ده مش جوه مجلد الملفات المؤقت، مرفوض.' };
  }
  return { ok: true, path: target };
}

export async function sendFileTool(args = {}, user = {}) {
  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'مفيش شات مربوط بالمستخدم.' };

  const name = basename(String(args.name || args.path || 'file.txt'));
  const extCheck = checkExtension(name);
  if (!extCheck.ok) return extCheck;

  let filePath;
  if (typeof args.content === 'string' && args.content.length) {
    // محتوى نصي: بنكتبه في مجلد المستخدم جوه الـoutbox.
    const dir = join(outboxRoot(), String(user.id || 'anon'));
    await mkdir(dir, { recursive: true });
    filePath = join(dir, `${Date.now()}-${name}`);
    await writeFile(filePath, args.content, 'utf8');
  } else if (args.path) {
    const resolved = await resolveOutboxPath(args.path);
    if (!resolved.ok) return resolved;
    filePath = resolved.path;
  } else {
    return { ok: false, error: 'محتاج مسار ملف جوه مجلد الملفات، أو محتوى نصي.' };
  }

  const info = await stat(filePath).catch(() => null);
  if (!info) return { ok: false, error: 'مش قادر أقرا الملف.' };
  if (info.size > MAX_BYTES) {
    return { ok: false, error: `الملف ${Math.round(info.size / 1024 / 1024)} ميجا، والحد ٤٥ ميجا.` };
  }

  const { readFile } = await import('node:fs/promises');
  const buffer = await readFile(filePath);
  await sendDocument(chatId, buffer, name, MIME[extCheck.ext] || 'application/octet-stream');
  return { ok: true, name, bytes: info.size, text: `اتبعت الملف: ${name}` };
}
