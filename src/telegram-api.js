// أبسط طبقة للتعامل مع Telegram Bot API: نداء، تقسيم رسائل، إرسال نص، تنزيل ملف.
// منفصلة عن telegram.js عشان أي حاجة تانية (زي أداة الفيديو) تستخدمها من غير
// ما تعمل دورة في الاستيراد مع منطق معالجة التحديثات.
import { config } from './config.js';
import { formatForRtl } from './rtl.js';
import { telegramPlainLinks } from './telegram-links.js';

const telegramText = text => formatForRtl(telegramPlainLinks(text));

const MAX_LEN = 3800;

// حاجز النص الفاضي: تليجرام بيرفض أي رسالة نصها فاضي أو مسافات (400)، والرد
// الفاضي للمستخدم بيبان كأن البوت اتكسر. كل مسارات الإرسال النصي بتعدّي من هنا،
// فالحاجز في مكان واحد بدل ما يتكرر في كل نداء.
function nonEmptyText(text) {
  return telegramText(text).trim();
}

// الأخطاء اللي بتستاهل محاولة تانية: الشبكة قطعت (fetch failed / timeout) أو
// تليجرام رد 5xx أو 429. الخطأ 400 معناه الطلب نفسه غلط، فمفيش فايدة من الإعادة.
function retryableTelegramError(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 429 || status >= 500;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// إعادة واحدة بس: رسالة مكررة أهون من رد ضايع، لكن مش هنكرر أكتر من كده.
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
  // كل رد خارج لتيليجرام بيعدّي من هنا، فده المكان الوحيد اللي محتاج نظبط فيه الاتجاه.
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

// رسالة بأزرار (inline keyboard). التأكيد بيرجع كـcallback_query على نفس الرسالة.
// لو النص فاضي مفيش نداء خالص: تليجرام بيرفضه، والأزرار من غيره مش مفيدة.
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

// صورة برابط: تليجرام بيجيب الصورة بنفسه، فمفيش بايتات بتتحمل عندنا.
export async function sendPhoto(chatId, photoUrl, caption = '') {
  const payload = { chat_id: chatId, photo: photoUrl };
  if (caption) payload.caption = telegramText(caption).slice(0, 900);
  await callTelegram('sendPhoto', payload);
}

// رفع ملف لتيليجرام (فويس نوت أو صوت) لازم multipart، مش JSON زي باقي النداءات.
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

// فويس نوت (دائرة الصوت في تليجرام) — لازم OGG/Opus.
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

// ملف مستند (زي النسخة الاحتياطية) — multipart برضه.
export async function sendDocument(chatId, buffer, filename, mime = 'application/gzip') {
  return callTelegramFile('sendDocument', { chat_id: chatId }, {
    field: 'document',
    buffer,
    name: filename,
    mime,
  });
}

// مسار احتياطي: ملف صوت عادي بدل الفويس نوت.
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

// تعديل رسالة موجودة: نفس الحاجز، لأن تليجرام بيرفض تعديل بنص فاضي.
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

// ملف تليجرام بيتمشي على خطوتين: getFile بيجيب المسار، وبعدها بننزّل البايتات.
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
