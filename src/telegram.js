import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';
import {
  MAX_MEDIA_BYTES,
  describeTelegramMedia,
  inlinePart,
  planFor,
  shrinkImage,
  textPart,
  tooBigMessage,
} from './media.js';
import { pdfToText } from './pdf-text.js'; import { mediaMarker, saveMedia } from './media-store.js';
import { reply } from './service.js';
import { ZipError, readZip, zipToText } from './zip.js';
import { readXlsx, sheetsToText } from './xlsx.js';
import {
  answerCallback,
  callTelegram,
  downloadFile,
  editMessageText,
  getFile,
  sendAudio,
  sendDocument,
  sendText,
  sendVoice,
  setWebhook as setWebhookRequest,
  splitMessage,
} from './telegram-api.js';
import { formatDraft, setCategory, setStatus } from './expenses.js';
import { cancelReminder, deleteNote } from './manage.js';
import { setMemberStatus, welcomeMessage } from './members.js';
import { createSetupToken } from './web/auth.js';
import { ownerUser, resolveUser } from './users.js';
import { buildStatus } from './status.js';
import { formatLocalFull } from './time.js';
import { formatLocation, saveLocation } from './locations.js';
import { buildVoiceNote } from './tts.js';
import { pickReaction } from './reactions.js';

// All the Telegram plumbing lives in telegram-api.js. Here is only the logic that answers updates,
// and this export keeps the older files working unchanged.
export { callTelegram, downloadFile, getFile, sendAudio, sendDocument, sendText, sendVoice, splitMessage };

export async function setWebhook() {
  if (!config.publicUrl) {
    logger.warn('no public url, webhook not set', { source: 'telegram.setWebhook' });
    return { skipped: true };
  }
  const result = await setWebhookRequest();
  logger.info('webhook set', {
    source: 'telegram.setWebhook',
    url: `${config.publicUrl}/telegram/webhook`,
  });
  return result;
}

const HELP = `I am Rafiq, your personal assistant.

Try telling me:
- "remind me to pay the internet bill tomorrow at 10"
- "save a note: project idea ..."
- "show me the notes that mention ..."
- "summary of today"
- "make a 5 second video of a desert at sunset"

And also:
- Send me a voice note and I will listen to it and answer what is in it.
- Send me a photo and I will look at it and tell you what is in it.
- Send me a PDF or a text file and I will read it.`;

// Handle one update coming from Telegram.
// A button press arrives as a callback_query, not a message. Here we confirm or cancel an expense.
// Admin buttons: mg:del:<kind>:<id> to delete or cancel and mg:no:<kind>:<id> to back out.
async function handleManageCallback({ callback, data, user, chatId }) {
  const [, action, kind, rawId] = data.split(':');
  const id = Number(rawId);
  const messageId = callback.message?.message_id;
  if (!user || !id) {
    await answerCallback(callback.id, 'I cannot find that.');
    return { ignored: 'no user or id' };
  }

  if (action === 'no') {
    await answerCallback(callback.id, 'OK, I left it as it is');
    if (messageId) await editMessageText(chatId, messageId, 'OK, I left it as it is.');
    return { replied: 'kept' };
  }

  if (kind === 'note') {
    const note = await deleteNote(user.id, id);
    await answerCallback(callback.id, note ? 'deleted' : 'not found');
    if (messageId) {
      await editMessageText(
        chatId,
        messageId,
        note ? `🗑️ Note deleted: ${note.title}` : 'You do not have this note.',
      );
    }
    return { replied: note ? 'deleted' : 'missing' };
  }

  const reminder = await cancelReminder(user.id, id);
  await answerCallback(callback.id, reminder ? 'canceled' : 'not found');
  if (messageId) {
    await editMessageText(
      chatId,
      messageId,
      reminder ? `❌ Reminder canceled: ${reminder.text}` : 'That reminder is not pending anyway.',
    );
  }
  return { replied: reminder ? 'canceled' : 'missing' };
}

async function handleCallback(callback) {
  const chatId = String(callback?.message?.chat?.id ?? '');
  const data = String(callback?.data || '');
  if (!chatId || !/^(exp|expcat|mg|mb):/.test(data)) return { ignored: 'unknown callback' };

  // Category button press: we change the draft category, and ask again to confirm if still needed.
  if (data.startsWith('expcat:')) {
    const [, rawId, rawCategory] = data.split(':');
    const categoryUser = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
    const expenseId = Number(rawId);
    if (!categoryUser || !expenseId) {
      await answerCallback(callback.id, 'I cannot find that expense.');
      return { ignored: 'no user or id' };
    }
    const updated = await setCategory(categoryUser.id, expenseId, rawCategory);
    await answerCallback(callback.id, updated ? `Categorized: ${updated.category}` : 'That expense was already confirmed or canceled.');
    const catMessageId = callback.message?.message_id;
    if (catMessageId) {
      await editMessageText(
        chatId,
        catMessageId,
        updated
          ? `Category: ${updated.category} - the expense is still a draft (${updated.amount} EGP), tap confirm on the message above.`
          : 'That expense was already confirmed or canceled.',
      );
    }
    return { replied: updated ? 'category set' : 'already handled', id: expenseId };
  }

  if (data.startsWith('mb:')) {
    const owner = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
    const [, action, rawId] = data.split(':');
    const memberId = Number(rawId);
    if (!owner || owner.role !== 'owner' || !memberId) {
      await answerCallback(callback.id, 'Not available.');
      return { ignored: 'not owner' };
    }
    const messageId = callback.message?.message_id;
    if (action === 'no') {
      await answerCallback(callback.id, 'OK, I left it');
      if (messageId) await editMessageText(chatId, messageId, 'OK, I left it as it is.');
      return { replied: 'kept' };
    }
    const result = await setMemberStatus(owner.id, memberId, 'removed');
    await answerCallback(callback.id, result.ok ? 'canceled' : result.error);
    if (messageId) {
      await editMessageText(
        chatId,
        messageId,
        result.ok ? `🚫 Canceled ${result.member.display_name || `#${memberId}`}` : result.error,
      );
    }
    return { replied: result.ok ? 'removed' : 'failed' };
  }

  if (data.startsWith('mg:')) {
    const manageUser = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
    return handleManageCallback({ callback, data, user: manageUser, chatId });
  }

  const [, action, rawId] = data.split(':');
  const id = Number(rawId);
  const user = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
  if (!user || !id) {
    await answerCallback(callback.id, 'I cannot find that expense.');
    return { ignored: 'no user or id' };
  }

  const status = action === 'ok' ? 'confirmed' : 'canceled';
  const expense = await setStatus(user.id, id, status); if (expense && status === 'confirmed') { await import('./automation-expense.js').then((m) => m.fireExpenseAutomations(user.id, expense)).catch(() => {}); }
  await answerCallback(callback.id, expense ? (action === 'ok' ? 'saved' : 'canceled') : 'not found');

  const messageId = callback.message?.message_id;
  if (!messageId) return { replied: status };
  if (!expense) {
    await editMessageText(chatId, messageId, 'That expense was already confirmed or canceled.');
    return { replied: 'already handled' };
  }
  await editMessageText(
    chatId,
    messageId,
    action === 'ok'
      ? `✅ Saved: ${expense.amount} EGP (${expense.category}) on ${expense.spent_at}`
      : `❌ Canceled: ${expense.amount} EGP (${expense.category})`,
  );
  return { replied: status, id: expense.id };
}

export async function processUpdate(update) {
  if (update?.callback_query) return handleCallback(update.callback_query);
  // A live location arrives as an edited_message, so we read that too.
  const message = update?.message || update?.edited_message;
  if (!message) return { ignored: 'no message' };
  const chatId = String(message.chat?.id ?? '');
  if (!chatId) return { ignored: 'no chat id' };

  // For photos and files Telegram puts the description in caption, not in text.
  const text = String(message.text || message.caption || '').trim();
  const media = describeTelegramMedia(message);
  // The text of the message the user is replying to (text or a file/photo caption).
  const replyTo = message.reply_to_message;
  const quoted = replyTo
    ? String(replyTo.text || replyTo.caption || (replyTo.voice ? '[voice message]' : '') || '').trim() || null
    : null;
  const inviteCode = text.match(/^\/start\s+(\S+)/)?.[1] || null;
  const user = await resolveUser({
    chatId,
    displayName: message.from?.first_name || null,
    inviteCode,
  });

  if (!user) {
    logger.warn('message from a chat with no access, ignored', {
      source: 'telegram.processUpdate',
      chatId,
      had_invite_code: Boolean(inviteCode),
    });
    return { ignored: 'no access' };
  }

  // A new account with no invite code: it is created pending, and the owner gets a notice to activate it from
  // /web/admin. There is no access to the bot or the data before that approval.
  if (user.status === 'pending') {
    if (user.justCreated) {
      const owner = await ownerUser();
      if (owner && owner.chat_id && String(owner.chat_id) !== String(chatId)) {
        const adminUrl = config.publicUrl ? `${config.publicUrl}/web/admin` : '/web/admin';
        await sendText(
          owner.chat_id,
          [
            `Someone new messaged Rafiq: ${user.display_name || 'no name'} (#${user.id}).`,
            `If you approve, activate them at: ${adminUrl}`,
          ].join('\n'),
        );
      }
      logger.info('pending member created', {
        source: 'telegram.processUpdate',
        chatId,
        user_id: user.id,
      });
      await sendText(chatId, 'Hello! Your request arrived. Your account is waiting for approval, and I can help as soon as it is active.');
      return { replied: 'pending created' };
    }
    await sendText(chatId, 'Your account is still waiting for approval. I can help as soon as it is active.');
    return { replied: 'pending' };
  }
  if (user.status !== 'active') {
    await sendText(chatId, 'This account is suspended. Contact the bot owner if you want to come back.');
    return { replied: 'blocked' };
  }

  // First thing: a marker that the message arrived and Rafiq is working on it. For voice we wait for the transcript
  // and choose the reaction from its content, not from the fact that it is a voice note.
  if (media?.kind !== 'voice') {
    await reactSeen(chatId, message.message_id, { text, kind: media?.kind || 'text' });
  }

  // First time: a new member learns what they have from the welcome message.
  const justJoined = inviteCode
    && user.role === 'member'
    && user.invite_code === inviteCode
    && Date.now() - new Date(user.created_at).getTime() < 120_000;

  // Location: we save it and ask whether they want anything based on it.
  const location = message.location || message.venue?.location || null;
  if (location) {
    const saved = await saveLocation(user.id, {
      lat: location.latitude,
      lon: location.longitude,
      accuracy: location.horizontal_accuracy,
      live: Boolean(message.location?.live_period),
    });
    if (!saved) {
      await sendText(chatId, 'I received coordinates I cannot read. Send the location again.');
      return { ignored: 'bad location' };
    }
    await sendText(
      chatId,
      `Saved your location: ${formatLocation(saved)}\nIf you want something based on it (nearest place, distance, direction), tell me and I will work it out.`,
    );
    return { replied: 'location saved' };
  }

  if (!text && !media) {
    await sendText(chatId, 'Send me a text message, a voice note, a photo or a file, and I will answer.');
    return { ignored: 'nothing to read' };
  }
  if (text && !(Number(update.update_id) < 0)) { try { const autoMod = await import('./automation-keyword.js'); await autoMod.fireKeywordAutomations(user, text); } catch (err) { logger.warn('keyword automation failed', { source: 'telegram.processUpdate' }); } }  if (justJoined) {
    await sendText(chatId, welcomeMessage(user));
    return { replied: 'welcome' };
  }
  // The web password setup link: generated per user, valid for 15 minutes and for one use.
  if (text.startsWith('/web')) {
    if (!config.publicUrl) {
      await sendText(chatId, 'The web link is not configured on the server yet.');
      return { replied: 'no public url' };
    }
    const { token, expiresAt } = await createSetupToken(user.id);
    await sendText(
      chatId,
      [
        'Web password setup link (one use, valid until ',
        `${formatLocalFull(expiresAt, user.timezone || config.timezone)}):`,
        `${config.publicUrl}/setup?token=${token}`,
        '',
        `Your username on the sign-in page: ${user.display_name || `#${user.id}`}`,
        'Type it exactly as it is (not an email and not a phone number).',
      ].join('\n'),
    );
    return { replied: 'web setup link' };
  }
  if (text.startsWith('/status')) {
    // The status holds provider details and quotas, so it is shown to the owner only.
    if (user.role !== 'owner') {
      await sendText(chatId, 'That command is for the owner only.');
      return { replied: 'status refused' };
    }
    await sendText(chatId, await buildStatus());
    return { replied: 'status' };
  }
  if (text.startsWith('/start') || text.startsWith('/help')) {
    const name = user.display_name ? ` ${user.display_name}` : '';
    await sendText(chatId, `Hello${name}, I am Rafiq 👋\n\n${HELP}`);
    return { replied: 'help' };
  }

  let answer;
  try {
    await callTelegram('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    answer = media
      ? await answerMedia({ user, media, caption: text, quoted, chatId, messageId: message.message_id })
      : await reply({ user, text, quoted, channel: 'telegram' });
  } catch (err) {
    logger.error('failed to answer a message', err, {
      source: 'telegram.processUpdate',
      chatId,
      user_id: user.id,
      kind: media?.kind || 'text',
    });
    await sendText(chatId, 'Something went wrong on my side. Try again in a little while.').catch(() => {});
    return { error: String(err) };
  }
  // Delivery on its own: if it fails on the network we only log it, because the reply itself was built fine.
  try {
    // Voice reply setting: mirror (default) answers a voice with a voice, always replies with voice, off stays text.
    const voiceMode = String(process.env.RF_TELEGRAM_VOICE || 'mirror').toLowerCase();
    // If the tool already sent a voice with the same words, we do not send it as text again.
    if (user.voiceSentText && String(user.voiceSentText).trim() === String(answer).trim()) {
      return { replied: true, kind: 'voice' };
    }
    // Voice for long replies, text for short ones or ones with numbers or links.
    const hasLinkOrNumber = /https?:\/\/|\d/.test(String(answer));
    const longEnough = String(answer).trim().length > 180;
    const wantsVoice = voiceMode === 'always'
      || (voiceMode === 'mirror' && media?.kind === 'voice')
      || (voiceMode !== 'off' && longEnough && !hasLinkOrNumber);
    if (wantsVoice && !hasLinkOrNumber && await sendVoiceAnswer(chatId, answer)) {
      return { replied: true, kind: 'voice' };
    }
    await sendText(chatId, answer);
    return { replied: true, kind: media?.kind || 'text' };
  } catch (err) {
    logger.error('failed to deliver the answer', err, {
      source: 'telegram.processUpdate',
      chatId,
      user_id: user.id,
      kind: media?.kind || 'text',
    });
    return { error: `deliver: ${String(err)}` };
  }
}

// An instant reaction to the incoming message: an emoji that fits the kind of message (question, news, complaint,
// photo, voice note...), not a fixed mark. If Telegram rejects the emoji we try 👍, and if it rejects
// the whole reaction we carry on normally without bothering the user.
async function reactSeen(chatId, messageId, { text = '', kind = 'text' } = {}) {
  if (!messageId) return;
  const { emoji, category } = pickReaction({ text, kind, id: messageId });
  const react = (value) => callTelegram('setMessageReaction', {
    chat_id: chatId,
    message_id: messageId,
    is_big: false,
    reaction: [{ type: 'emoji', emoji: value }],
  });
  try {
    await react(emoji);
    logger.info('reaction sent', { source: 'telegram.reaction', chatId, message_id: messageId, category });
  } catch {
    await react('👍').catch(() => {});
  }
}

// The voice reply: Telegram only. Links are taken out of the speech and sent in a text message
// on their own, so whoever listens does not have to hear a URL spelled out.
async function sendVoiceAnswer(chatId, text) {
  const links = String(text || '').match(/https?:\/\/\S+/g) || [];
  const spoken = String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spoken) return false;
  try {
    const note = await buildVoiceNote(spoken);
    const duration = Math.max(1, Math.round(note.seconds || 0));
    if (note.kind === 'voice') await sendVoice(chatId, note.buffer, { duration });
    else await sendAudio(chatId, note.buffer, { duration });
    if (links.length) await sendText(chatId, links.join('\n'));
    return true;
  } catch (err) {
    logger.warn('voice reply failed, sending text instead', err, { source: 'telegram.voice' });
    return false;
  }
}

// A voice note, photo or file: we download it, see whether we can read it, and then reply.
async function answerMedia({ user, media, caption = '', quoted = null, chatId = null, messageId = null }) {
  const plan = planFor(media);
  if (plan.mode === 'unsupported') return plan.message;
  const isPdfFile = String(plan.mimeType || '') === 'application/pdf'; const hardCap = isPdfFile ? 20 * 1024 * 1024 : MAX_MEDIA_BYTES; if (media.size > hardCap) return tooBigMessage(media.fileName, media.size);

  const info = await getFile(media.fileId);
  if ((info.file_size || 0) > hardCap) {
    return tooBigMessage(media.fileName, info.file_size);
  }
  const data = await downloadFile(info.file_path);

  if (plan.mode === 'transcribe') {
    const transcript = await transcribeVoice(data, plan.mimeType);
    // The reaction to a voice note is chosen from its words, once we know what was said.
    if (chatId && messageId) {
      await reactSeen(chatId, messageId, { text: transcript || '', kind: 'text' });
    }
    if (!transcript) return 'Sorry, the recording is not clear. Try sending it again or write what is in it.';
    // We also keep the voice note itself so it can play in the web chat, and the transcript
    // is stored with it in the same message.
    const voiceId = await saveMedia(user.id, { kind: 'voice', mime: plan.mimeType || 'audio/ogg', bytes: data });
    const voiceStored = voiceId ? `${mediaMarker(voiceId, 'voice')}${transcript}` : transcript;
    return reply({ user, text: transcript, quoted, channel: 'telegram', media: { storeText: voiceStored } });
  }

  const parts = [];
  if (caption) parts.push({ type: 'text', text: caption });
  if (plan.mode === 'sheet') {
    try {
      parts.push({ type: 'text', text: sheetsToText(readXlsx(data), media.fileName) });
    } catch (err) {
      return `I cannot open the sheet "${media.fileName}": ${String(err.message || err).slice(0, 120)}. Try exporting it as CSV and I will read it.`;
    }
  } else if (plan.mode === 'zip') {
    try {
      const archive = readZip(data);
      if (!archive.files.length) {
        return 'I opened the archive but it has no text or code files I can read. Send the file you need directly.';
      }
      parts.push({ type: 'text', text: zipToText(archive, media.fileName) });
    } catch (err) {
      if (err instanceof ZipError) return `I cannot open "${media.fileName}": ${err.message}`;
      throw err;
    }
  } else if (plan.mode === 'docx') { const part = docxPart(data, media.fileName); if (!part.ok) return part.message; parts.push({ type: 'text', text: part.text }); } else if (plan.mode === 'text') {
    parts.push(textPart(data, media.fileName));
  } else {
    if (isPdfFile && (data.length > 6 * 1024 * 1024 || Number(media.size || 0) > MAX_MEDIA_BYTES || Number(info.file_size || 0) > MAX_MEDIA_BYTES)) { const ex = pdfToText(data); if (!ex.ok) return `"${media.fileName}" is ${Math.round(data.length / 1048576)} MB and I cannot pull text out of it - its pages are probably scanned images. Send me the first two pages as photos, or split it.`; parts.push({ type: 'text', text: `This is a large file "${media.fileName}" (${Math.round(data.length / 1048576)} MB), so I read the text inside it myself. Answer what is in it in English, and if there are dates, amounts or names, mention them.

${ex.text}` }); } else { parts.push({ type: 'text', text: plan.prompt });
    // Phone photos are shrunk first so the request does not cross the provider limits.
    const isImage = String(plan.mimeType || '').startsWith('image/');
    const payload = isImage ? await shrinkImage(data) : data;
    parts.push(inlinePart(isImage ? 'image/jpeg' : plan.mimeType, payload)); }
  }

  // We store the photo or file so it shows in the web chat, and the marker goes before the text.
  const savedId = await saveMedia(user.id, {
    kind: media.kind || 'file',
    mime: plan.mimeType || media.mimeType || 'application/octet-stream',
    bytes: data,
  });
  const label = storedTextFor(media, caption);
  const stored = savedId ? `${mediaMarker(savedId, media.kind || 'file')}${label}` : label;
  return reply({
    user,
    text: caption || plan.prompt || '',
    channel: 'telegram',
    media: { parts, storeText: stored },
  });
}

async function transcribeVoice(data, mimeType) {
  const transcript = await llm.transcribe({ data: data.toString('base64'), mimeType });
  const clean = String(transcript || '').trim();
  if (!clean || /^\[.+\]$/.test(clean)) return '';
  return clean;
}

// What is stored in the database instead of the photo or file itself (there is nowhere to keep it,
// and the schema is fixed). The model sees the attachment in that one reply only.
function storedTextFor(media, caption) {
  const label = media.kind === 'photo' ? '📷 Photo' : `📎 File: ${media.fileName}`;
  return caption ? `${label} — ${caption}` : label;
}

// Record the update to prevent duplicates (Telegram resends if the reply is slow).
export async function claimUpdate(updateId) {
  if (!updateId) return true;
  const { rowCount } = await query(
    'INSERT INTO telegram_updates (update_id) VALUES ($1) ON CONFLICT DO NOTHING',
    [updateId],
  );
  return rowCount > 0;
}
// A Word file is a zip with word/document.xml inside; we pull clean text out of it instead of refusing the file.
function docxToText(buffer, fileName) {
    try {
          const archive = readZip(buffer);
          const entry = (archive.files || []).find((file) => /^word\/document\.xml$/i.test(file.name));
          if (!entry) return `I cannot read "${fileName}": there is no text inside. Try exporting it as PDF.`;
          const text = entry.text
            .replace(/<\/w:p>/g, '\n')
            .replace(/<w:tab[^>]*\/>/g, ' ')
            .replace(/<[^>]+>/g, '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          if (!text) return `The file "${fileName}" has no text I can read (it may be images only).`;
          return `Content of "${fileName}":\n\n${text}`;
    } catch (err) {
          return `I cannot read "${fileName}": ${String(err.message || err).slice(0, 120)}. Try exporting it as PDF.`;
    }
}
// We wrap the Word function: a readable file becomes text for the model, an unreadable one becomes a clear reply without calling the model.
function docxPart(buffer, fileName) {
    const text = docxToText(buffer, fileName);
    if (String(text).startsWith('I cannot')) return { ok: false, message: text };
    return { ok: true, text };
}

// Automation comes in through the same door as ordinary messages: same memory, tools and context.
export async function runAutomationPrompt(chatId, prompt) {
    return processUpdate({
          update_id: -Date.now(),
          message: {
                  message_id: 0,
                  date: Math.floor(Date.now() / 1000),
                  chat: { id: Number(chatId), type: 'private' },
                  from: { id: Number(chatId), is_bot: false, first_name: config.ownerName },
                  text: String(prompt || ''),
          },
    });
}