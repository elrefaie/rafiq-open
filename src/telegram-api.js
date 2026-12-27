// The thinnest layer over the Telegram Bot API: one call, message splitting, sending text, downloading a file.
// Kept separate from telegram.js so anything else (like the video tool) can use it without
// creating an import cycle with the update-handling logic.
import { config } from './config.js';
import { formatForRtl } from './rtl.js';
import { telegramPlainLinks } from './telegram-links.js';

const telegramText = text => formatForRtl(telegramPlainLinks(text));

const MAX_LEN = 3800;

// The empty-text guard: Telegram rejects any message whose text is empty or whitespace (400), and an
// empty reply to the user looks like the bot is broken. Every text send path goes through here,
// so the guard lives in one place instead of being repeated in every call.
function nonEmptyText(text) {
  return telegramText(text).trim();
}

// Errors worth retrying: the network dropped (fetch failed / timeout), or
// Telegram returned 5xx or 429. A 400 means the request itself is wrong, so retrying is pointless.
function retryableTelegramError(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 429 || status >= 500;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// One retry only: a duplicate message is better than a lost reply, but no more than that.
export async function callTelegram(method, payload = {}) {
  const url = `${config.telegram.apiBase}/bot${config.telegram.token}/${method}`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        data = { ok: false, raw };
      }
      if (!res.ok || data.ok === false) {
        throw new Error(`Telegram ${method} ${res.status}: ${raw.slice(0, 300)}`);
      }
      return data.result;
    } catch (err) {
      lastError = err;
      if (attempt === 1 || !retryableTelegramError(err)) break;
      await wait(400);
    }
  }
  throw lastError;
}

export function splitMessage(text, max = MAX_LEN) {
  const value = String(text ?? '');
  if (value.length <= max) return [value];
  const chunks = [];
  let rest = value;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export async function sendText(chatId, text) {
  // Every reply going out to Telegram passes through here, so this is the only place the direction needs setting.
  const chunks = splitMessage(nonEmptyText(text));
  for (const chunk of chunks) {
    if (!chunk) continue;
    await callTelegram('sendMessage', {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true,
    });
  }
}

// A message with buttons (inline keyboard). The confirmation comes back as a callback_query on the same message.
// If the text is empty there is no call at all: Telegram rejects it, and buttons on their own are useless.
export async function sendButtons(chatId, text, rows) {
  const value = nonEmptyText(text);
  if (!value) return null;
  return callTelegram('sendMessage', {
    chat_id: chatId,
    text: value,
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: rows },
  });
}

// An image by URL: Telegram fetches the image itself, so no bytes are downloaded here.
export async function sendPhoto(chatId, photoUrl, caption = '') {
  const payload = { chat_id: chatId, photo: photoUrl };
  if (caption) payload.caption = telegramText(caption).slice(0, 900);
  await callTelegram('sendPhoto', payload);
}

// Uploading a file to Telegram (voice note or audio) needs multipart, not JSON like the other calls.
export async function callTelegramFile(method, fields, file) {
  const url = `${config.telegram.apiBase}/bot${config.telegram.token}/${method}`;
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  form.set(file.field, new Blob([file.buffer], { type: file.mime }), file.name);
  const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(90_000) });
  const raw = await res.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = { ok: false, raw };
  }
  if (!res.ok || data.ok === false) {
    throw new Error(`Telegram ${method} ${res.status}: ${raw.slice(0, 300)}`);
  }
  return data.result;
}

// A voice note (the round audio in Telegram) - needs OGG/Opus.
export async function sendVoice(chatId, oggBuffer, { duration = 0 } = {}) {
  const fields = { chat_id: chatId };
  if (duration) fields.duration = duration;
  return callTelegramFile('sendVoice', fields, {
    field: 'voice',
    buffer: oggBuffer,
    name: 'news.ogg',
    mime: 'audio/ogg',
  });
}

// A document file (like the backup) - multipart as well.
export async function sendDocument(chatId, buffer, filename, mime = 'application/gzip') {
  return callTelegramFile('sendDocument', { chat_id: chatId }, {
    field: 'document',
    buffer,
    name: filename,
    mime,
  });
}

// Fallback path: a normal audio file instead of a voice note.
export async function sendAudio(chatId, wavBuffer, { duration = 0 } = {}) {
  const fields = { chat_id: chatId };
  if (duration) fields.duration = duration;
  return callTelegramFile('sendAudio', fields, {
    field: 'audio',
    buffer: wavBuffer,
    name: 'news.wav',
    mime: 'audio/wav',
  });
}

export async function answerCallback(callbackId, text = '') {
  await callTelegram('answerCallbackQuery', { callback_query_id: callbackId, text }).catch(() => {});
}

// Editing an existing message: the same guard, because Telegram rejects an edit with empty text.
export async function editMessageText(chatId, messageId, text) {
  const value = nonEmptyText(text);
  if (!value) return null;
  return callTelegram('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: value,
    disable_web_page_preview: true,
  }).catch(() => {});
}

// A Telegram file takes two steps: getFile returns the path, then the bytes are downloaded.
export async function getFile(fileId) {
  return callTelegram('getFile', { file_id: fileId });
}

export async function downloadFile(filePath) {
  const url = `${config.telegram.apiBase}/file/bot${config.telegram.token}/${filePath}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Telegram file ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function setWebhook() {
  if (!config.publicUrl) {
    return { skipped: true };
  }
  const payload = {
    url: `${config.publicUrl}/telegram/webhook`,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  };
  if (config.telegram.webhookSecret) payload.secret_token = config.telegram.webhookSecret;
  return callTelegram('setWebhook', payload);
}
