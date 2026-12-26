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

// كل حاجة تليجرام في telegram-api.js. هنا بس منطق الرد على التحديثات،
// والتصدير ده عشان باقي الملفات القديمة تفضل شغالة زي ما هي.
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

const HELP = `أنا رفيق، مساعدك الشخصي.

جرب تقولي:
- "فكرني أدفع فاتورة النت بكرة الساعة 10"
- "احفظ ملاحظة: فكرة مشروع ..."
- "هات الملاحظات اللي فيها ..."
- "ملخص النهاردة"
- "اعمل فيديو ٥ ثواني لصحرا وقت الغروب"

وكمان:
- ابعتلي فويس وأنا أسمعه وأرد على اللي فيه.
- ابعتلي صورة وأنا أبص عليها وأقولك اللي فيها.
- ابعتلي PDF أو ملف نصي وأنا أقراه.`;

// تنفيذ تحديث واحد جاي من تليجرام.
// ضغط الزرار بيوصل كـcallback_query، مش رسالة. هنا بنأكد أو نلغي مصروف.
// زراير الإدارة: mg:del:<kind>:<id> للحذف/الإلغاء و mg:no:<kind>:<id> للتراجع.
async function handleManageCallback({ callback, data, user, chatId }) {
  const [, action, kind, rawId] = data.split(':');
  const id = Number(rawId);
  const messageId = callback.message?.message_id;
  if (!user || !id) {
    await answerCallback(callback.id, 'مش قادر ألاقي الحاجة دي.');
    return { ignored: 'no user or id' };
  }

  if (action === 'no') {
    await answerCallback(callback.id, 'تمام، سبتها زي ما هي');
    if (messageId) await editMessageText(chatId, messageId, 'تمام، سبتها زي ما هي.');
    return { replied: 'kept' };
  }

  if (kind === 'note') {
    const note = await deleteNote(user.id, id);
    await answerCallback(callback.id, note ? 'اتمسحت' : 'مش موجودة');
    if (messageId) {
      await editMessageText(
        chatId,
        messageId,
        note ? `🗑️ اتمسحت الملاحظة: ${note.title}` : 'الملاحظة دي مش موجودة عندك.',
      );
    }
    return { replied: note ? 'deleted' : 'missing' };
  }

  const reminder = await cancelReminder(user.id, id);
  await answerCallback(callback.id, reminder ? 'اتلغى' : 'مش موجود');
  if (messageId) {
    await editMessageText(
      chatId,
      messageId,
      reminder ? `❌ اتلغى التذكير: ${reminder.text}` : 'التذكير ده مش منتظر أصلًا.',
    );
  }
  return { replied: reminder ? 'canceled' : 'missing' };
}

async function handleCallback(callback) {
  const chatId = String(callback?.message?.chat?.id ?? '');
  const data = String(callback?.data || '');
  if (!chatId || !/^(exp|expcat|mg|mb):/.test(data)) return { ignored: 'unknown callback' };

  // ضغط زرار الفئة: بنغيّر تصنيف المسودة، وبنسأله يأكد بعدها لو لسه محتاج.
  if (data.startsWith('expcat:')) {
    const [, rawId, rawCategory] = data.split(':');
    const categoryUser = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
    const expenseId = Number(rawId);
    if (!categoryUser || !expenseId) {
      await answerCallback(callback.id, 'مش قادر ألاقي المصروف ده.');
      return { ignored: 'no user or id' };
    }
    const updated = await setCategory(categoryUser.id, expenseId, rawCategory);
    await answerCallback(callback.id, updated ? `اتصنّف: ${updated.category}` : 'المصروف ده اتأكد أو اتلغى قبل كده.');
    const catMessageId = callback.message?.message_id;
    if (catMessageId) {
      await editMessageText(
        chatId,
        catMessageId,
        updated
          ? `التصنيف: ${updated.category} — المصروف لسه مسودة (${updated.amount} جنيه)، دوس تأكيد من الرسالة اللي فوق.`
          : 'المصروف ده اتأكد أو اتلغى قبل كده.',
      );
    }
    return { replied: updated ? 'category set' : 'already handled', id: expenseId };
  }

  if (data.startsWith('mb:')) {
    const owner = await resolveUser({ chatId, displayName: callback.from?.first_name || null });
    const [, action, rawId] = data.split(':');
    const memberId = Number(rawId);
    if (!owner || owner.role !== 'owner' || !memberId) {
      await answerCallback(callback.id, 'مش متاح.');
      return { ignored: 'not owner' };
    }
    const messageId = callback.message?.message_id;
    if (action === 'no') {
      await answerCallback(callback.id, 'تمام، سيبته');
      if (messageId) await editMessageText(chatId, messageId, 'تمام، سيبته زي ما هو.');
      return { replied: 'kept' };
    }
    const result = await setMemberStatus(owner.id, memberId, 'removed');
    await answerCallback(callback.id, result.ok ? 'اتلغى' : result.error);
    if (messageId) {
      await editMessageText(
        chatId,
        messageId,
        result.ok ? `🚫 اتلغى ${result.member.display_name || `#${memberId}`}` : result.error,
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
    await answerCallback(callback.id, 'مش قادر ألاقي المصروف ده.');
    return { ignored: 'no user or id' };
  }

  const status = action === 'ok' ? 'confirmed' : 'canceled';
  const expense = await setStatus(user.id, id, status); if (expense && status === 'confirmed') { await import('./automation-expense.js').then((m) => m.fireExpenseAutomations(user.id, expense)).catch(() => {}); }
  await answerCallback(callback.id, expense ? (action === 'ok' ? 'اتسجلت' : 'اتلغت') : 'مش موجود');

  const messageId = callback.message?.message_id;
  if (!messageId) return { replied: status };
  if (!expense) {
    await editMessageText(chatId, messageId, 'المصروف ده اتأكد أو اتلغى قبل كده.');
    return { replied: 'already handled' };
  }
  await editMessageText(
    chatId,
    messageId,
    action === 'ok'
      ? `✅ اتسجلت: ${expense.amount} جنيه (${expense.category}) يوم ${expense.spent_at}`
      : `❌ اتلغت: ${expense.amount} جنيه (${expense.category})`,
  );
  return { replied: status, id: expense.id };
}

export async function processUpdate(update) {
  if (update?.callback_query) return handleCallback(update.callback_query);
  // live location بيوصل كـedited_message، فبنقراه هو كمان.
  const message = update?.message || update?.edited_message;
  if (!message) return { ignored: 'no message' };
  const chatId = String(message.chat?.id ?? '');
  if (!chatId) return { ignored: 'no chat id' };

  // الصور والملفات تليجرام بيبعت وصفها في caption مش في text.
  const text = String(message.text || message.caption || '').trim();
  const media = describeTelegramMedia(message);
  // نص الرسالة اللي المستخدم بيرد عليها (نص أو تعليق ملف/صورة).
  const replyTo = message.reply_to_message;
  const quoted = replyTo
    ? String(replyTo.text || replyTo.caption || (replyTo.voice ? '[رسالة صوتية]' : '') || '').trim() || null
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

  // حساب جديد من غير كود: بيتعمل pending، والمالك بيتبعتله إشعار يفعّله من
  // /web/admin. مفيش أي وصول للبوت أو للبيانات قبل الموافقة دي.
  if (user.status === 'pending') {
    if (user.justCreated) {
      const owner = await ownerUser();
      if (owner && owner.chat_id && String(owner.chat_id) !== String(chatId)) {
        const adminUrl = config.publicUrl ? `${config.publicUrl}/web/admin` : '/web/admin';
        await sendText(
          owner.chat_id,
          [
            `حد جديد كلّم رفيق: ${user.display_name || 'من غير اسم'} (#${user.id}).`,
            `لو موافق عليه فعّله من: ${adminUrl}`,
          ].join('\n'),
        );
      }
      logger.info('pending member created', {
        source: 'telegram.processUpdate',
        chatId,
        user_id: user.id,
      });
      await sendText(chatId, 'أهلاً! طلبك وصل. حسابك مستني موافقة، وأول ما يتفعّل هقدر أساعدك.');
      return { replied: 'pending created' };
    }
    await sendText(chatId, 'حسابك لسه مستني الموافقة. هقدر أساعدك أول ما يتفعّل.');
    return { replied: 'pending' };
  }
  if (user.status !== 'active') {
    await sendText(chatId, 'الحساب ده موقوف. كلّم صاحب البوت لو حابب ترجع.');
    return { replied: 'blocked' };
  }

  // أول حاجة: علامة إن الرسالة وصلت ورفيق شغال عليها. الفويس بنستنى تفريغه
  // ونختار الرياكشن على محتواه، مش على إنه فويس.
  if (media?.kind !== 'voice') {
    await reactSeen(chatId, message.message_id, { text, kind: media?.kind || 'text' });
  }

  // أول مرة: العضو الجديد بيعرف من رسالة الترحيب إيه اللي عنده.
  const justJoined = inviteCode
    && user.role === 'member'
    && user.invite_code === inviteCode
    && Date.now() - new Date(user.created_at).getTime() < 120_000;

  // موقع: بنحفظه وبنسأل لو عايز حاجة على أساسه.
  const location = message.location || message.venue?.location || null;
  if (location) {
    const saved = await saveLocation(user.id, {
      lat: location.latitude,
      lon: location.longitude,
      accuracy: location.horizontal_accuracy,
      live: Boolean(message.location?.live_period),
    });
    if (!saved) {
      await sendText(chatId, 'وصلتني إحداثيات مش مفهومة. ابعت الموقع تاني.');
      return { ignored: 'bad location' };
    }
    await sendText(
      chatId,
      `سجلت موقعك: ${formatLocation(saved)}\nلو عايز حاجة على أساسه (أقرب حاجة، مسافة، اتجاه) قولي وأنا أحسبها.`,
    );
    return { replied: 'location saved' };
  }

  if (!text && !media) {
    await sendText(chatId, 'ابعتلي رسالة نصية، أو فويس، أو صورة، أو ملف، وأنا أرد عليك.');
    return { ignored: 'nothing to read' };
  }
  if (text && !(Number(update.update_id) < 0)) { try { const autoMod = await import('./automation-keyword.js'); await autoMod.fireKeywordAutomations(user, text); } catch (err) { logger.warn('keyword automation failed', { source: 'telegram.processUpdate' }); } }  if (justJoined) {
    await sendText(chatId, welcomeMessage(user));
    return { replied: 'welcome' };
  }
  // لينك إعداد باسورد الويب: بيتولد لكل مستخدم، صالح ١٥ دقيقة ولمرة واحدة.
  if (text.startsWith('/web')) {
    if (!config.publicUrl) {
      await sendText(chatId, 'لينك الويب مش متظبط على السيرفر لسه.');
      return { replied: 'no public url' };
    }
    const { token, expiresAt } = await createSetupToken(user.id);
    await sendText(
      chatId,
      [
        'لينك إعداد باسورد الويب (لمرة واحدة، صالح لحد ',
        `${formatLocalFull(expiresAt, user.timezone || config.timezone)}):`,
        `${config.publicUrl}/setup?token=${token}`,
        '',
        `اسم المستخدم بتاعك في صفحة الدخول: ${user.display_name || `#${user.id}`}`,
        'اكتبه زي ما هو بالظبط (مش إيميل ولا رقم تليفون).',
      ].join('\n'),
    );
    return { replied: 'web setup link' };
  }
  if (text.startsWith('/status')) {
    // الحالة فيها تفاصيل المزوّدين والحصص، فبتطلع للمالك بس.
    if (user.role !== 'owner') {
      await sendText(chatId, 'الأمر ده للمالك بس.');
      return { replied: 'status refused' };
    }
    await sendText(chatId, await buildStatus());
    return { replied: 'status' };
  }
  if (text.startsWith('/start') || text.startsWith('/help')) {
    const name = user.display_name ? ` يا ${user.display_name}` : '';
    await sendText(chatId, `أهلاً${name}، أنا رفيق 👋\n\n${HELP}`);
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
    await sendText(chatId, 'حصل خطأ مؤقت عندي. جرب تاني بعد شوية.').catch(() => {});
    return { error: String(err) };
  }
  // التسليم لوحده: لو فشل بسبب الشبكة بنسجل بس، لأن الرد نفسه اتعمل صح.
  try {
    // إعداد الرد الصوتي: mirror (افتراضي) فويس يرد على فويس، always كل الردود، off كتابة دايمًا.
    const voiceMode = String(process.env.RF_TELEGRAM_VOICE || 'mirror').toLowerCase();
    // لو الأداة بعتت فويس بنفس الكلام، مش بنبعته مكتوب تاني.
    if (user.voiceSentText && String(user.voiceSentText).trim() === String(answer).trim()) {
      return { replied: true, kind: 'voice' };
    }
    // فويس للردود الطويلة، ونص للقصير أو اللي فيه أرقام أو لينكات.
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

// رياكشن فوري على الرسالة الواردة: إيموجي مناسب لنوع الرسالة (سؤال، خبر، شكوى،
// صورة، فويس…) مش علامة ثابتة. لو تليجرام رفض الإيموجي بنجرب 👍، ولو رفض
// الرياكشن كله بنكمل عادي من غير ما نزعّل المستخدم.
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

// الرد الصوتي: تليجرام بس. اللينكات بتتشال من الكلام وتتبعت في رسالة نصية
// لوحدها، عشان اللي بيسمع مايضطرش يسمع URL بحروفه.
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

// فويس أو صورة أو ملف: بننزّله، وبنشوف نقدر نقراه ولا لأ، وبعدها بنرد.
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
    // الرياكشن على الفويس بيتختار من كلامه، بعد ما نعرف إيه اللي اتقال.
    if (chatId && messageId) {
      await reactSeen(chatId, messageId, { text: transcript || '', kind: 'text' });
    }
    if (!transcript) return 'معلش، التسجيل مش واضح. جرب تبعته تاني أو اكتب اللي فيه.';
    // بنحفظ الفويس نفسه كمان عشان يتشغّل في الشات على الويب، والتفريغ
    // بيتخزن معاه في نفس الرسالة.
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
      return `مش قادر أفتح الشيت «${media.fileName}»: ${String(err.message || err).slice(0, 120)}. جرّب تصدّره CSV وأنا أقراه.`;
    }
  } else if (plan.mode === 'zip') {
    try {
      const archive = readZip(data);
      if (!archive.files.length) {
        return 'فتحت الأرشيف بس مفيهوش ملفات نصية أو كود أقدر أقراه. ابعت الملف اللي محتاجه على طول.';
      }
      parts.push({ type: 'text', text: zipToText(archive, media.fileName) });
    } catch (err) {
      if (err instanceof ZipError) return `مش قادر أفتح «${media.fileName}»: ${err.message}`;
      throw err;
    }
  } else if (plan.mode === 'docx') { const part = docxPart(data, media.fileName); if (!part.ok) return part.message; parts.push({ type: 'text', text: part.text }); } else if (plan.mode === 'text') {
    parts.push(textPart(data, media.fileName));
  } else {
    if (isPdfFile && (data.length > 6 * 1024 * 1024 || Number(media.size || 0) > MAX_MEDIA_BYTES || Number(info.file_size || 0) > MAX_MEDIA_BYTES)) { const ex = pdfToText(data); if (!ex.ok) return `«${media.fileName}» حجمه ${Math.round(data.length / 1048576)} ميجا ومش قادر أطلع منه نص — غالبًا صفحاته صور ممسوحة. ابعتلي أول صفحتين كصور، أو قسّمه.`; parts.push({ type: 'text', text: `ده ملف «${media.fileName}» كبير (${Math.round(data.length / 1048576)} ميجا) فقريت النص اللي جواه بنفسي. رد على اللي فيه بالعامية المصرية، ولو فيه تواريخ أو مبالغ أو أسماء اذكرها.

${ex.text}` }); } else { parts.push({ type: 'text', text: plan.prompt });
    // صور الموبايل بتتصغّر الأول عشان الطلب ما يتخطاش حدود المزوّد.
    const isImage = String(plan.mimeType || '').startsWith('image/');
    const payload = isImage ? await shrinkImage(data) : data;
    parts.push(inlinePart(isImage ? 'image/jpeg' : plan.mimeType, payload)); }
  }

  // بنحفظ الصورة/الملف عشان يظهر في الشات على الويب، والعلامة بتتحط قبل النص.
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

// اللي بيتحفظ في الداتابيز بدل الصورة أو الملف نفسه (مفيش مكان نخزنه فيه،
// والمخطط ثابت). الموديل بيشوف الوسيط في نفس الرد بس.
function storedTextFor(media, caption) {
  const label = media.kind === 'photo' ? '📷 صورة' : `📎 ملف: ${media.fileName}`;
  return caption ? `${label} — ${caption}` : label;
}

// تسجيل التحديث لمنع التكرار (تليجرام بيعيد الإرسال لو الرد اتأخر).
export async function claimUpdate(updateId) {
  if (!updateId) return true;
  const { rowCount } = await query(
    'INSERT INTO telegram_updates (update_id) VALUES ($1) ON CONFLICT DO NOTHING',
    [updateId],
  );
  return rowCount > 0;
}
// الوورد ملف zip جواه word/document.xml؛ بنطلّع منه نص نضيف بدل ما نرفض الملف.
function docxToText(buffer, fileName) {
    try {
          const archive = readZip(buffer);
          const entry = (archive.files || []).find((file) => /^word\/document\.xml$/i.test(file.name));
          if (!entry) return `مش قادر أقرا «${fileName}»: مفيش نص جواه. جرّب تصدّره PDF.`;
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
          if (!text) return `الملف «${fileName}» مفيهوش نص أقدر أقراه (يمكن صور بس).`;
          return `محتوى «${fileName}»:\n\n${text}`;
    } catch (err) {
          return `مش قادر أقرا «${fileName}»: ${String(err.message || err).slice(0, 120)}. جرّب تصدّره PDF.`;
    }
}
// بنلف دالة الوورد: ملف مقروء = نص للموديل، وملف مقروءش = رد واضح من غير ما ننده الموديل.
function docxPart(buffer, fileName) {
    const text = docxToText(buffer, fileName);
    if (String(text).startsWith('مش قادر')) return { ok: false, message: text };
    return { ok: true, text };
}

// الأوتوميشن بيدخل من نفس باب الرسايل العادي: نفس الذاكرة والأدوات والسياق.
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
