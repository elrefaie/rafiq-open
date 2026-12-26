// الوسائط: فويس، صور، وملفات.
// الملف ده هو المكان الوحيد اللي بيعرف إيه اللي بنقدر نقراه، وإزاي بنحوّله
// لحاجة الموديل يفهمها، وإيه اللي بنقوله لصاحب البوت لما النوع مش مدعوم.
// أي قناة جديدة (الويب مثلاً) هتستخدم نفس الدوال دي من غير ما تكرر المنطق.

// تليجرام بيسمح للبوت ينزّل لحد 20 ميجا، وجيميناي بياخد 20 ميجا في الطلب كله.
// 15 ميجا رقم آمن للاتنين.
export const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

// صور الموبايل بتيجي ٣-٥ ميجا، والموديل بيحسبها توكنز كبيرة جدًا (413 عند جروق).
// بنصغّرها قبل ما تتبعت: أقصى 1024px وJPEG بجودة معقولة، والبايتات بتقل كتير
// من غير ما التفاصيل اللي محتاجينها تضيع.
export const MAX_IMAGE_BYTES = 220 * 1024;

// أقصى عدد حروف بنبعتها من ملف نصي كبير. الباقي بيتقص وبيتقال للعضو.
const MAX_TEXT_CHARS = 60_000;

const AUDIO_MIME = new Set([
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
  'audio/flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/webm',
]);

const IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/gif',
]);

const PDF_MIME = new Set(['application/pdf']);

const SHEET_MIME = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
]);

const ZIP_MIME = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'multipart/x-zip',
]);

const TEXT_MIME = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'text/html',
  'text/xml',
  'text/yaml',
  'text/x-yaml',
  'application/json',
  'application/xml',
  'application/x-yaml',
  'application/javascript',
  'application/x-sh',
]);

// تليجرام بيبعت ملفات كتير بـ application/octet-stream، فبنعرفها من الامتداد.
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|sql|sh|ini|conf|log|env)$/i;

const TYPE_LABEL = [
  [/(\.docx?$)|(wordprocessingml)/i, 'وورد'],
  [/(\.xlsx?$)|(spreadsheetml)/i, 'إكسل'],
  [/(\.pptx?$)|(presentationml)/i, 'بوربوينت'],
  [/(\.(zip|rar|7z|gz|tar)$)|(zip|compressed)/i, 'ملف مضغوط'],
  [/(\.(exe|apk|dmg|msi)$)/i, 'ملف برنامج'],
  [/^video\//i, 'فيديو'],
  [/(\.(epub|mobi)$)/i, 'كتاب إلكتروني'],
];

// رسالة تليجرام → وصف موحّد للوسيط. بترجع null لو الرسالة مش فيها وسيط.
export function describeTelegramMedia(message) {
  if (!message) return null;

  if (message.voice) {
    return {
      kind: 'voice',
      fileId: message.voice.file_id,
      mimeType: message.voice.mime_type || 'audio/ogg',
      size: message.voice.file_size || 0,
      fileName: 'voice.ogg',
      durationSeconds: message.voice.duration || 0,
    };
  }

  // تليجرام بيبعت الصورة بأكتر من مقاس، وآخر واحد في اللستة هو الأكبر.
  if (Array.isArray(message.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    return {
      kind: 'photo',
      fileId: largest.file_id,
      mimeType: 'image/jpeg',
      size: largest.file_size || 0,
      fileName: 'photo.jpg',
    };
  }

  if (message.document) {
    return {
      kind: 'file',
      fileId: message.document.file_id,
      mimeType: message.document.mime_type || '',
      size: message.document.file_size || 0,
      fileName: message.document.file_name || 'file',
    };
  }

  // ملف صوتي مرفوع كـ audio (مش فويس مسجّل): بنتعامل معاه زي أي ملف.
  if (message.audio) {
    return {
      kind: 'file',
      fileId: message.audio.file_id,
      mimeType: message.audio.mime_type || '',
      size: message.audio.file_size || 0,
      fileName: message.audio.file_name || 'audio',
    };
  }

  return null;
}

// الوسيط بيمشي في أي طريق: تفريغ صوت، قراءة، أو نوع مش مدعوم.
export function planFor({ kind, mimeType = '', fileName = '' }) {
  const mime = String(mimeType).toLowerCase().split(';')[0].trim();

  if (kind === 'voice') return { mode: 'transcribe', mimeType: mime || 'audio/ogg' };
  if (SHEET_MIME.has(mime) || /\.xlsx$/i.test(fileName)) return { mode: 'sheet' };
  if (ZIP_MIME.has(mime) || /\.zip$/i.test(fileName)) return { mode: 'zip' };
  if (kind === 'photo') return { mode: 'read', mimeType: 'image/jpeg', prompt: PHOTO_PROMPT };
  if (IMAGE_MIME.has(mime)) return { mode: 'read', mimeType: mime, prompt: PHOTO_PROMPT };
  if (PDF_MIME.has(mime)) return { mode: 'read', mimeType: 'application/pdf', prompt: filePrompt(fileName) };
  if (AUDIO_MIME.has(mime)) return { mode: 'read', mimeType: mime, prompt: AUDIO_PROMPT };
  if (TEXT_MIME.has(mime) || (!mime && TEXT_EXT.test(fileName)) || (mime === 'application/octet-stream' && TEXT_EXT.test(fileName))) {
    return { mode: 'text' };
  }
  if (/\.docx$/i.test(fileName) || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return { mode: 'docx' }; return { mode: 'unsupported', message: unsupportedMessage(fileName, mime) };
}

const PHOTO_PROMPT =
  'دي صورة بعتها صاحبك. بص عليها كويس ورد على اللي فيها بالعامية المصرية. لو فيها كلام أو أرقام أو تفاصيل مهمة، اقراها واذكرها.';

const AUDIO_PROMPT =
  'ده تسجيل صوتي بعته صاحبك. اسمعه ورد على اللي فيه بالعامية المصرية.';

function filePrompt(fileName) {
  return `ده ملف «${fileName}» بعته صاحبك. اقرا محتواه ورد على اللي فيه بالعامية المصرية. لو فيه حاجات مهمة زي تواريخ أو مبالغ أو أسماء، اذكرها.`;
}

// بترجع نص جاهز يتقال للمستخدم بدل ما الموديل يتنده.
export function unsupportedMessage(fileName, mimeType = '') {
  const label = TYPE_LABEL.find(([pattern]) => pattern.test(fileName) || pattern.test(mimeType))?.[1];
  const name = fileName ? `«${fileName}»` : 'الملف ده';
  const kind = label ? ` (${label})` : '';
  return `مش قادر أقرا ${name}${kind}. ابعتلي الملف PDF أو نص عادي، أو صورة منه، وأنا أرد على اللي فيه.`;
}

export function tooBigMessage(fileName, sizeBytes) {
  const mb = Math.round((Number(sizeBytes) || 0) / (1024 * 1024));
  const name = fileName ? `«${fileName}»` : 'الملف';
  return `${name} حجمه ${mb > 0 ? `${mb} ميجا` : 'كبير'}، وأنا بقرا لحد ${MAX_MEDIA_BYTES / (1024 * 1024)} ميجا. ابعت الجزء المهم منه أو صورته.`;
}

// الملف النصي بيتحول لنص عادي الموديل يقراه.
export function textPart(buffer, fileName) {
  const raw = buffer.toString('utf8').replace(/\u0000/g, '');
  const cut = raw.length > MAX_TEXT_CHARS;
  const body = cut ? raw.slice(0, MAX_TEXT_CHARS) : raw;
  const note = cut ? `\n\n[الملف أطول من كده. ده أول ${MAX_TEXT_CHARS} حرف]` : '';
  return { type: 'text', text: `محتوى الملف «${fileName}»:\n\n${body}${note}` };
}

// صورة أو PDF أو صوت: بيتحول لـ inline data (base64) زي ما الموديل بيطلب.
export function inlinePart(mimeType, buffer) {
  return { type: 'inline', mimeType, data: buffer.toString('base64') };
}


// تصغير الصورة بـffmpeg-static (موجود مع الحزمة) قبل ما تروح للموديل.
export async function shrinkImage(buffer, { maxBytes = MAX_IMAGE_BYTES } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length <= maxBytes) return buffer;
  try {
    const ffmpegPath = (await import('ffmpeg-static')).default;
    if (!ffmpegPath) return buffer;
    const { spawn } = await import('node:child_process');
    const out = await new Promise((resolve, reject) => {
      const proc = spawn(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error',
        '-i', 'pipe:0',
        '-vf', 'scale=1024:1024:force_original_aspect_ratio=decrease',
        '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
      ]);
      const chunks = [];
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}`))));
      proc.stdin.on('error', () => {});
      proc.stdin.end(buffer);
    });
    return out.length && out.length < buffer.length ? out : buffer;
  } catch {
    return buffer;
  }
}
