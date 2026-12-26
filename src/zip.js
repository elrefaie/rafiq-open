// فك أرشيف ZIP من غير أي مكتبة خارجية: بنقرا الـcentral directory بنفسنا
// وبفك الضغط بـzlib (deflate خام). المحتوى بيتبني كشجرة + نص للموديل،
// والمخاطر الأمنية (zip slip، باينري، انفجار الحجم) متقفلة من هنا.
import zlib from 'node:zlib';

// حدود الأمان. أي واحد فيهم بيتخطى = رفض برسالة واضحة، مش محاولة.
export const LIMITS = {
  maxEntries: 200, // عدد الملفات جوه الأرشيف
  maxTotalBytes: 20 * 1024 * 1024, // الحجم بعد الفك
  maxDepth: 6, // عمق المجلدات
  maxFileChars: 40_000, // أقصى نص من ملف واحد
  maxFilesRead: 40, // أقصى عدد ملفات نقراها فعلاً
};

// امتدادات مش بنقراها: تنفيذي، أو باينري، أو مقفول.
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

// مسار آمن: مفيش مطلق، مفيش ..، مفيش حرف درايف، ومفيش شرطة مائلة معكوسة.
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

// بنرجّع قايمة الإدخالات من الـcentral directory (المكان الموثوق للأحجام والأسماء).
export function listEntries(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new ZipError('not_zip', 'الملف مش ZIP سليم.');
  const count = buffer.readUInt16LE(eocd + 10);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    throw new ZipError('zip64', 'الأرشيف بصيغة ZIP64، مش مدعوم.');
  }

  const entries = [];
  let p = offset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) {
      throw new ZipError('corrupt', 'الأرشيف تالف.');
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
  if (entry.flags & 0x1) throw new ZipError('encrypted', 'الأرشيف متشفّر بكلمة سر.');
  const p = entry.localOffset;
  if (p + 30 > buffer.length || buffer.readUInt32LE(p) !== 0x04034b50) {
    throw new ZipError('corrupt', 'الأرشيف تالف.');
  }
  const nameLen = buffer.readUInt16LE(p + 26);
  const extraLen = buffer.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const raw = buffer.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: LIMITS.maxFileChars * 8 });
  throw new ZipError('method', `طريقة ضغط مش مدعومة (${entry.method}).`);
}

function looksBinary(buf) {
  const sample = buf.slice(0, 1024);
  for (const byte of sample) if (byte === 0) return true;
  return false;
}

// النتيجة: شجرة + ملفات مقروءة + اللي اتخطى وليه.
export function readZip(buffer) {
  const entries = listEntries(buffer);
  if (entries.length > LIMITS.maxEntries) {
    throw new ZipError(
      'too_many',
      `الأرشيف فيه ${entries.length} ملف، والحد ${LIMITS.maxEntries}. ابعت الجزء اللي محتاجه بس.`,
    );
  }

  let total = 0;
  const files = [];
  const skipped = [];

  for (const entry of entries) {
    const name = safeName(entry.name);
    if (!name) {
      throw new ZipError('unsafe_path', 'الأرشيف فيه مسار مش آمن (زي .. أو مسار مطلق)، فرفضته.');
    }
    if (name.endsWith('/')) continue; // مجلد
    total += entry.size;
    if (total > LIMITS.maxTotalBytes) {
      throw new ZipError(
        'too_big',
        `الأرشيف بعد الفك أكبر من ${Math.round(LIMITS.maxTotalBytes / (1024 * 1024))} ميجا. ابعت الجزء اللي محتاجه بس.`,
      );
    }
    const extension = ext(name);
    if (BLOCKED_EXT.has(extension)) {
      skipped.push({ name, reason: 'نوع مش بنقراه' });
      continue;
    }
    if (files.length >= LIMITS.maxFilesRead) {
      skipped.push({ name, reason: 'تخطينا حد عدد الملفات المقروءة' });
      continue;
    }
    let content;
    try {
      content = extract(buffer, entry);
    } catch (err) {
      if (err instanceof ZipError) throw err;
      skipped.push({ name, reason: 'مقدرناش نفكّه' });
      continue;
    }
    if (looksBinary(content)) {
      skipped.push({ name, reason: 'ملف باينري' });
      continue;
    }
    const text = content.toString('utf8');
    files.push({
      name,
      size: entry.size,
      text: text.length > LIMITS.maxFileChars ? `${text.slice(0, LIMITS.maxFileChars)}\n…[اتقص]` : text,
    });
  }

  return { files, skipped, totalBytes: total, entryCount: entries.length };
}

// الشكل اللي الموديل بيقراه: شجرة الأول، وبعدها محتوى كل ملف.
export function zipToText(result, archiveName) {
  const tree = result.files.map((f) => `- ${f.name}`).join('\n');
  const skipped = result.skipped.length
    ? `\n\nملفات موجودة بس متقرتش:\n${result.skipped.map((s) => `- ${s.name} (${s.reason})`).join('\n')}`
    : '';
  const bodies = result.files
    .map((f) => `--- ${f.name} ---\n${f.text}`)
    .join('\n\n');
  return `محتوى الأرشيف «${archiveName}» (${result.entryCount} إدخال، ${result.files.length} ملف مقروء):\n\nشجرة الملفات:\n${tree}${skipped}\n\n${bodies}`;
}
