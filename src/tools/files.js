// The tool that sends a file to the user on Telegram. The limits are enforced here in code:
// allowed extensions only, a 45 MB maximum, and the file must sit inside Rafiq's outbox
// folder - not any path on the server (so it cannot send .env or system files).
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { sendDocument } from '../telegram-api.js';

export const MAX_BYTES = 45 * 1024 * 1024;

const ALLOWED = new Set(['pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'json', 'png', 'jpg', 'jpeg', 'zip']);
// Anything that executes or loads as code is refused, even if the extension looks allowed.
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
  if (!ext) return { ok: false, error: 'The file needs a clear extension.' };
  if (BLOCKED.has(ext)) return { ok: false, error: `The .${ext} extension is blocked (executable or code files).` };
  if (!ALLOWED.has(ext)) {
    return { ok: false, error: `The .${ext} extension is not allowed. Allowed: ${[...ALLOWED].join(', ')}` };
  }
  return { ok: true, ext };
}

// A safe path: it must be inside the outbox, and realpath is used so it cannot be gamed with ..
export async function resolveOutboxPath(input) {
  const root = await realpath(outboxRoot()).catch(() => null);
  if (!root) return { ok: false, error: 'The temporary files folder does not exist.' };
  const target = await realpath(resolve(String(input || ''))).catch(() => null);
  if (!target) return { ok: false, error: 'The file does not exist.' };
  if (target !== root && !target.startsWith(root + sep)) {
    return { ok: false, error: 'That path is not inside the temporary files folder, refused.' };
  }
  return { ok: true, path: target };
}

export async function sendFileTool(args = {}, user = {}) {
  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'No chat is linked to that user.' };

  const name = basename(String(args.name || args.path || 'file.txt'));
  const extCheck = checkExtension(name);
  if (!extCheck.ok) return extCheck;

  let filePath;
  if (typeof args.content === 'string' && args.content.length) {
    // Text content: written into the user's folder inside the outbox.
    const dir = join(outboxRoot(), String(user.id || 'anon'));
    await mkdir(dir, { recursive: true });
    filePath = join(dir, `${Date.now()}-${name}`);
    await writeFile(filePath, args.content, 'utf8');
  } else if (args.path) {
    const resolved = await resolveOutboxPath(args.path);
    if (!resolved.ok) return resolved;
    filePath = resolved.path;
  } else {
    return { ok: false, error: 'A file path inside the files folder, or text content, is needed.' };
  }

  const info = await stat(filePath).catch(() => null);
  if (!info) return { ok: false, error: 'The file cannot be read.' };
  if (info.size > MAX_BYTES) {
    return { ok: false, error: `The file is ${Math.round(info.size / 1024 / 1024)} MB and the limit is 45 MB.` };
  }

  const { readFile } = await import('node:fs/promises');
  const buffer = await readFile(filePath);
  await sendDocument(chatId, buffer, name, MIME[extCheck.ext] || 'application/octet-stream');
  return { ok: true, name, bytes: info.size, text: `File sent: ${name}` };
}
