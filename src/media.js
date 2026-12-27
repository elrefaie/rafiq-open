// Media: voice notes, images and files.
// This file is the only place that knows what we can read, how we turn it
// into something the model understands, and what we tell the bot owner when a type is not supported.
// Any new channel (the web, for example) uses these same functions without repeating the logic.

// Telegram lets the bot download up to 20 MB, and Gemini takes 20 MB for the whole request.
// 15 MB is a safe number for both.
export const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

// Phone photos arrive at 3-5 MB, and the model counts them as very large token counts (413 from Groq).
// We shrink them before sending: at most 1024px and JPEG at a reasonable quality, which cuts the bytes a lot
// without losing the detail we need.
export const MAX_IMAGE_BYTES = 220 * 1024;

// Max characters sent from a large text file. The rest is cut and the member is told.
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

// Telegram sends many files as application/octet-stream, so we identify them by extension.
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|sql|sh|ini|conf|log|env)$/i;

const TYPE_LABEL = [
  [/(\.docx?$)|(wordprocessingml)/i, 'Word'],
  [/(\.xlsx?$)|(spreadsheetml)/i, 'Excel'],
  [/(\.pptx?$)|(presentationml)/i, 'PowerPoint'],
  [/(\.(zip|rar|7z|gz|tar)$)|(zip|compressed)/i, 'compressed archive'],
  [/(\.(exe|apk|dmg|msi)$)/i, 'installer'],
  [/^video\//i, 'video'],
  [/(\.(epub|mobi)$)/i, 'e-book'],
];

// A Telegram message turns into one normalized description of the attachment. Returns null when there is no attachment.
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

  // Telegram sends the image in several sizes, and the last one in the list is the largest.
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

  // An audio file uploaded as audio (not a recorded voice note): we treat it like any file.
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

// The attachment takes one route: voice transcription, reading, or an unsupported type.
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
  'This is an image the owner sent. Look at it closely and answer what is in it, in English. If it contains text, numbers or important details, read them and mention them.';

const AUDIO_PROMPT =
  'This is a voice recording the owner sent. Listen to it and answer what is in it, in English.';

function filePrompt(fileName) {
  return `This is the file "${fileName}" the owner sent. Read its content and answer what is in it, in English. If there are important things such as dates, amounts or names, mention them.`;
}

// Returns ready text to show the user instead of calling the model.
export function unsupportedMessage(fileName, mimeType = '') {
  const label = TYPE_LABEL.find(([pattern]) => pattern.test(fileName) || pattern.test(mimeType))?.[1];
  const name = fileName ? `"${fileName}"` : 'this file';
  const kind = label ? ` (${label})` : '';
  return `I cannot read ${name}${kind}. Send it as a PDF or plain text, or a photo of it, and I will answer what is in it.`;
}

export function tooBigMessage(fileName, sizeBytes) {
  const mb = Math.round((Number(sizeBytes) || 0) / (1024 * 1024));
  const name = fileName ? `"${fileName}"` : 'the file';
  return `${name} is ${mb > 0 ? `${mb} MB` : 'large'}, and I read up to ${MAX_MEDIA_BYTES / (1024 * 1024)} MB. Send the important part or a photo of it.`;
}

// A text file becomes plain text the model can read.
export function textPart(buffer, fileName) {
  const raw = buffer.toString('utf8').replace(/\u0000/g, '');
  const cut = raw.length > MAX_TEXT_CHARS;
  const body = cut ? raw.slice(0, MAX_TEXT_CHARS) : raw;
  const note = cut ? `\n\n[The file is longer than this. This is the first ${MAX_TEXT_CHARS} characters]` : '';
  return { type: 'text', text: `File content "${fileName}»:\n\n${body}${note}` };
}

// An image, PDF or audio becomes inline data (base64) as the model asks.
export function inlinePart(mimeType, buffer) {
  return { type: 'inline', mimeType, data: buffer.toString('base64') };
}


// Shrinking the image with ffmpeg-static (shipped with the package) before it reaches the model.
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
