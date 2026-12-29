// Unzip an archive with no external library: we read the central directory ourselves
// and inflate with zlib (raw deflate). The content becomes a tree plus text for the model,
// and the security risks (zip slip, binaries, size explosion) are closed off here.
import zlib from 'node:zlib';

// Safety limits. Crossing any of them means a refusal with a clear message, not an attempt.
export const LIMITS = {
  maxEntries: 200, // number of entries in the archive
  maxTotalBytes: 20 * 1024 * 1024, // size after extraction
  maxDepth: 6, // folder depth
  maxFileChars: 40_000, // max text from a single file
  maxFilesRead: 40, // max files we actually read
};

// Extensions we do not read: executables, binaries, or locked files.
const BLOCKED_EXT = new Set([
  'exe', 'dll', 'so', 'dylib', 'bin', 'apk', 'ipa', 'jar', 'msi', 'dmg', 'iso',
  'class', 'o', 'a', 'lib', 'obj', 'pdb', 'wasm', 'deb', 'rpm', 'bat', 'cmd',
  'com', 'scr', 'ps1', 'vbs', 'lnk', 'ttf', 'otf', 'woff', 'woff2', 'mp3', 'mp4',
  'avi', 'mov', 'mkv', 'wav', 'ogg', 'zip', 'rar', '7z', 'gz', 'tar', 'png',
  'jpg', 'jpeg', 'gif', 'webp', 'heic', 'pdf', 'docx', 'xlsx', 'pptx',
]);

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function ext(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}

// Safe path: not absolute, no .., no drive letter, no backslash.
export function safeName(rawName) {
  const name = String(rawName || '').replace(/\\/g, '/');
  if (!name) return null;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  const parts = name.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) return null;
  if (parts.length > LIMITS.maxDepth) return null;
  return parts.join('/');
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 66_000);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

// Return the entry list from the central directory (the trusted place for sizes and names).
export function listEntries(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new ZipError('not_zip', 'The file is not a valid ZIP.');
  const count = buffer.readUInt16LE(eocd + 10);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    throw new ZipError('zip64', 'The archive is ZIP64, which is not supported.');
  }

  const entries = [];
  let p = offset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) {
      throw new ZipError('corrupt', 'The archive is corrupt.');
    }
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.slice(p + 46, p + 46 + nameLen).toString('utf8');
    entries.push({ name, flags, method, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extract(buffer, entry) {
  if (entry.flags & 0x1) throw new ZipError('encrypted', 'The archive is encrypted with a password.');
  const p = entry.localOffset;
  if (p + 30 > buffer.length || buffer.readUInt32LE(p) !== 0x04034b50) {
    throw new ZipError('corrupt', 'The archive is corrupt.');
  }
  const nameLen = buffer.readUInt16LE(p + 26);
  const extraLen = buffer.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const raw = buffer.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: LIMITS.maxFileChars * 8 });
  throw new ZipError('method', `Unsupported compression method (${entry.method}).`);
}

function looksBinary(buf) {
  const sample = buf.slice(0, 1024);
  for (const byte of sample) if (byte === 0) return true;
  return false;
}

// Result: a tree, the files read, and what was skipped and why.
export function readZip(buffer) {
  const entries = listEntries(buffer);
  if (entries.length > LIMITS.maxEntries) {
    throw new ZipError(
      'too_many',
      `The archive has ${entries.length} entries and the limit is ${LIMITS.maxEntries}. Send only the part you need.`,
    );
  }

  let total = 0;
  const files = [];
  const skipped = [];

  for (const entry of entries) {
    const name = safeName(entry.name);
    if (!name) {
      throw new ZipError('unsafe_path', 'The archive contains an unsafe path (such as .. or an absolute path), so it was refused.');
    }
    if (name.endsWith('/')) continue; // folder
    total += entry.size;
    if (total > LIMITS.maxTotalBytes) {
      throw new ZipError(
        'too_big',
        `After extraction the archive is larger than ${Math.round(LIMITS.maxTotalBytes / (1024 * 1024))} MB. Send only the part you need.`,
      );
    }
    const extension = ext(name);
    if (BLOCKED_EXT.has(extension)) {
      skipped.push({ name, reason: 'type we do not read' });
      continue;
    }
    if (files.length >= LIMITS.maxFilesRead) {
      skipped.push({ name, reason: 'we passed the limit on files read' });
      continue;
    }
    let content;
    try {
      content = extract(buffer, entry);
    } catch (err) {
      if (err instanceof ZipError) throw err;
      skipped.push({ name, reason: 'we could not inflate it' });
      continue;
    }
    if (looksBinary(content)) {
      skipped.push({ name, reason: 'binary file' });
      continue;
    }
    const text = content.toString('utf8');
    files.push({
      name,
      size: entry.size,
      text: text.length > LIMITS.maxFileChars ? `${text.slice(0, LIMITS.maxFileChars)}\n...[truncated]` : text,
    });
  }

  return { files, skipped, totalBytes: total, entryCount: entries.length };
}

// The shape the model reads: the tree first, then each file content.
export function zipToText(result, archiveName) {
  const tree = result.files.map((f) => `- ${f.name}`).join('\n');
  const skipped = result.skipped.length
    ? `\n\nFiles present but not read:\n${result.skipped.map((s) => `- ${s.name} (${s.reason})`).join('\n')}`
    : '';
  const bodies = result.files
    .map((f) => `--- ${f.name} ---\n${f.text}`)
    .join('\n\n');
  return `Archive content "${archiveName}" (${result.entryCount} entries, ${result.files.length} files read):\n\nFile tree:\n${tree}${skipped}\n\n${bodies}`;
}
