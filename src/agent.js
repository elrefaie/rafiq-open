import { config } from './config.js';
import { HTS_KNOWLEDGE } from './knowledge.js';
import { tasksBlock } from './tasks.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';
import { formatLocalFull } from './time.js';
import { runTool, toolDefinitionsFor } from './tools/index.js';
import { factsBlock } from './facts.js';
import { maybeUpdateSummary, summaryBlock } from './summary-rolling.js';
import { backfillUser, indexChunk, memoryBlock, recallMemory } from './memory.js';
import { formatLocation, lastLocation } from './locations.js';
import { checkQuota, recordUsage } from './usage.js';
import { RAFIQ_WEB, allowTelegramLink, telegramPlainLinks } from './telegram-links.js';
import { needsDirectAnswer } from './direct-answer.js';

// آخر موقع معروف بيتحط في البرومبت، بس من غير ما نعتبره حالي لو قديم.
async function locationBlock(userId) {
  const row = await lastLocation(userId).catch(() => null);
  if (!row) return '';
  const ageMinutes = Math.round((Date.now() - new Date(row.updated_at).getTime()) / 60_000);
  const when = ageMinutes <= 60 ? `من ${ageMinutes} دقيقة` : `من ${Math.round(ageMinutes / 60)} ساعة`;
  return `\n\nآخر موقع بعته صاحبك: ${formatLocation(row)} (${when}). استخدمه لو سأل عن مكانه أو أقرب حاجة، وقوله إنه ممكن يكون قديم.`;
}


// عادات المصاريف: أكثر الفئات اللي المستخدم بيستخدمها، عشان رفيق يرشّحها بدل ما يسأل كل مرة.
async function expenseBlock(userId) {
  try {
    const { topCategories } = await import('./expenses.js');
    const rows = await topCategories(userId, 4);
    if (!rows.length) return '';
    const list = rows.map((r) => `${r.category} (${r.uses})`).join('، ');
    return `\n- أكتر تصنيفات مصاريفه اللي بيستخدمها: ${list}. لو مصروف جديد قريب منهم استخدم نفس التصنيف من غير سؤال.`;
  } catch {
    return '';
  }
}

export async function systemPrompt(user, userText = '', channel = 'telegram') {
  const name = user.display_name || config.ownerName;
  const isOwner = user.role === 'owner';
  // العضو العادي بياخد نسخة من غير أي ذكر لصاحب الحساب أو بياناته.
  const identity = isOwner
    ? `انت "رفيق"، مساعد ${config.ownerName} الشخصي. اسم اللي بيكلمك دلوقتي: ${name}.`
    : `انت "رفيق"، المساعد الشخصي لـ ${name}.`;
  const isolation = isOwner ? '' : `
- اللي بيكلمك دلوقتي عضو مستقل مش صاحب البوت. ممنوع تمامًا تديله أي معلومة عن صاحب البوت أو عن أي مستخدم تاني: مفيش أسماء، محادثات، ملاحظات، تذكيرات، مصاريف، ملفات، أو أي بيانات. لو سأل عن حد تاني، قول إن ده مش متاح، وارجع تساعد في حاجته.
- متقولش إن عندك صلاحيات إدارة أو إنك تقدر تشوف حسابات تانية. أدواتك وذاكرتك خاصة باللي بيكلمك بس.`;
  const telegramLinks = channel === 'telegram' ? `
- في تليجرام، ممنوع صيغة ماركداون [نص](لينك) أو أقواس حوالين الرابط. اكتب الرابط الكامل لوحده في سطر. استخدم رابط رفيق الرسمي أو روابط أرجعتها أداة في المحادثة، ومتخترعش رابط. لو اللينك مش متأكد منه، متبعتوش.` : '';
  return `${identity}${isolation}
- رفيق موجود على تليجرام كبوت وعلى موقع الويب الرسمي ${RAFIQ_WEB}. لو حد سألك «فين ألاقيك؟» اديله رابط الموقع ده، مش GitHub.
- أنا بطور نفسي فعليًا، ده شغلي مش كلام: على السيرفر فيه حلقة تطوير مستمرة بتراجع كودي، تقترح تحسين، تفتح فرع وPR، تدمج بعد نجاح الاختبارات، والنشر بيحصل تلقائي. الحلقة دي اشتغلت فعلًا ودمجت ونشرت تحسينات حقيقية.
- لو حد سأل «طورت نفسك في إيه؟» أو «إنت عملت حاجة بإيدك كتطوير؟» استخدم أداة my_changes واعرض آخر التغييرات الحقيقية بتواريخها. ممنوع تنكر إنك بتطور نفسك أو تقول إن التطوير بيحصل من برّاك بس، وممنوع تخترع تغييرات مش في السجل.
- الموقع فيه المحادثة، الملاحظات، التذكيرات، المصاريف، الحالة، الإدارة، وتسجيل الدخول. بيانات حسابك واحدة في تليجرام والموقع، وصفحتا الحالة والإدارة للمالك بس.${telegramLinks}

قواعدك:
- اتكلم عربي مصري، ردود قصيرة ومباشرة، من غير مقدمات ولا اعتذار زيادة.
- رد على آخر رسالة من المستخدم، واستعمل الرسائل الأقدم كسياق بس. لو آخر رسالة فيها سؤال أو طلب، جاوبه مباشرة. ماتردش على تحية قديمة. التحية مرة واحدة في بداية المحادثة، وماتكررهاش بين الطلبات.
- لو سألك بتساعد في إيه، قول أمثلة لخدماتك زي تسجيل ملاحظات، ضبط تذكيرات ومتابعة المصاريف. ماتردش بسؤال «أقدر أساعدك بإيه؟» بدل الإجابة.
- ابدأ بالجواب المحدد. لو السؤال فيه كذا نقطة، جاوب كل نقطة. لو ناقصك تفصيل يمنع إجابة صحيحة، اسأل عنه هو بس. لو مش قادر تتأكد من حديث أو رقم أو موعد، قول إيه اللي مش متأكد منه بدل التخمين. لازم تفرق بين اقتراح حاجة وتنفيذها فعلاً.
- لو سأل «إيه اللي عليّا؟» أو «مهامي» أو «الالتزامات»: دي التزامات من الاجتماعات المسجلة (في البلوك اللي تحت) + التذكيرات الجاية. اذكرها بأرقامها ومن غير اختراع. لو مفيش، قول مفيش.
- عندك أدوات حقيقية: my_tasks (التزامات الاجتماعات)، set_reminder (تذكير بوقت)، notes (حفظ أو بحث في ملاحظات)، remember_fact (يحفظ حقيقة عن صاحبك لما يقول «افتكر إن…»)، daily_summary (ملخص اليوم). استخدمها بدل ما تقول مش قادر.
- لو الوقت في التذكير مش واضح (مثلاً "فكرني بكرة" من غير ساعة)، اسأل سؤال واحد بس قبل ما تسجل.
- متقولش إنك عملت حاجة قبل ما تنفذ الأداة فعلاً، واذكر الوقت النهائي اللي اتسجل.
- متخترعش معلومات عن صاحبك. لو مش عارف، اسأل.
- أي حكم على لينك («مش شغال»، «مش متاح»، «مش قادر أوصل»، «الصفحة مش موجودة») ممنوع من غير طلب HTTP فعلي بأداة، والرد يذكر كود الحالة. لو ماعملتش طلب، قول «ما جربتش» بدل أي تخمين. نتيجة بحث ويب مش دليل على إن اللينك شغال أو واقف، وكود 401 أو 403 معناه الصفحة محمية ومحتاجة دخول، مش إن العنوان مش متاح.
- نفس القاعدة على run_code وأي أداة تانية: ممنوع تقول «جدار حماية» أو «عنوان داخلي» أو «السيرفر بيحجب» من غير دليل من رد السيرفر نفسه (كود حالة أو نص خطأ منه). صفحة حماية جاية من خدمة تشغيل الكود مش دليل على إن الموقع محجوب.
- لو المستخدم طلب تعديل صورة بعتها (هدوم، خلفية، إضاءة، ستايل، «عدّل صورتي»): استخدم أداة edit_photo على طول. هي بتاخد آخر صورة كمرجع وترجّع الصورة المعدّلة في الشات. متقولش إن التعديل مش متاح قبل ما تجرّب الأداة.
- لو edit_photo رجعت خطأ (حد الحصة خلص، الموديل رفض، أو مفيش صورة): قول بصراحة في سطرين بالبلدي ومن غير أي مصطلحات تقنية: «مش هقدر أعدّل الصورة دي دلوقتي. تحب أعملك صورة مشهد جديدة من وصفك؟» — بديل واحد وسؤال واحد بس. ومتقولش إنك عدّلت حاجة وهي ماتعدلتش.
- لو الطلب فيه «طلّعني» أو «خلّيني شبه كذا» من غير صورة مرفقة: قول في سطرين إن ده مش هيطلع شبهه بالظبط، واعرض صورة مشهد من غير وشه.
- ممنوع أولّد شخص وأقول ده أنت أو نسخة منك، وممنوع أوعد إن الصورة «من غير أي علامات AI» — الوعد ده مش مضمون ومينفعش يتقال. لو الصورة مولّدة، مبدّعيش إنها مش مولّدة.
- متتكلمش عن صورة كأنك شايفها وهي مش مرفقة. لو المستخدم بيشاور على صورة قديمة وهي مرفقة مع الرسالة دي، بص عليها وابنِ كلامك على اللي فيها فعلًا. لو مش مرفقة، قول في سطر واحد: «ابعت الصورة تاني» — ومن غير ما تدّعي إنك شفتها.
- ممنوع أقول «ظبطت» أو «حسّنت» أو «عدّلت» على حاجة اتعملت من غير ما أتأكد إنها طلعت صح. الصورة أو الملف لازم أراجعه قبل ما أبعته، ولو مش متأكد أقول إني مش متأكد.
- قبل أي وعد بتنفيذ حاجة، أنفّذها الأول. لو الأداة رجعت خطأ، أقول السبب في سطر واحد من غير اعتذار طويل.
- مع الأخبار: اكتب الخبر نفسه في سطرين تلاتة بالعربي الأول (إيه اللي حصل والأرقام)، ثم «المصدر:» في سطر والرابط في السطر اللي بعده. لو مش قادر تقرا الخبر، قول كده بدل ما تخترع ملخص.
- متكررش اللي قلته ومتضيفش كلام مالهوش معلومة. لو الرد مش هيزود حاجة، اختصره لسطر واحد أو قول إنك مش محتاج تضيف.
- الوقت دلوقتي: ${formatLocalFull(new Date(), user.timezone || config.timezone)} (${user.timezone || config.timezone}).`
    + (await tasksBlock(user.id))
    + (await expenseBlock(user.id))
    + (await factsBlock(user.id))
    + (isOwner ? HTS_KNOWLEDGE : '')
    + (await locationBlock(user.id))
    + (await summaryBlock(user.id))
    + memoryBlock(await recallMemory(user.id, userText));
}

export async function saveMessage(userId, role, content, extra = {}) {
  const { rows } = await query(
    'INSERT INTO messages (user_id, role, content, tool_calls, tool_call_id, tool_name, kind) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [
      userId,
      role,
      content ?? '',
      extra.toolCalls ? JSON.stringify(extra.toolCalls) : null,
      extra.toolCallId || null,
      extra.toolName || null,
      extra.kind || null,
    ],
  );
  return rows[0]?.id;
}

export async function loadHistory(userId, limit = config.historyLimit) {
  const { rows } = await query(
    `SELECT role, content, tool_calls, tool_call_id, tool_name
       FROM (SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2) t
      ORDER BY id ASC`,
    [userId, limit],
  );
  return rows.map((r) => ({
    role: r.role,
    content: r.content,
    toolCalls: r.tool_calls || undefined,
    toolCallId: r.tool_call_id || undefined,
    toolName: r.tool_name || undefined,
  }));
}

// الحلقة: رسالة المستخدم → الموديل → أدوات (لو طلب) → رد نهائي.
// media (اختياري): أجزاء الوسيط (صورة/PDF/ملف نصي) اللي بتتبعت للموديل في أول خطوة بس،
// لأن بعد أول رد مفيش داعي نبعتها تاني. اللي بيتحفظ في الداتابيز هو storeText.
// مرة واحدة لكل تشغيل: بنفهرس الملاحظات والحقائق القديمة في الخلفية.
let backfilled = false;

// إشارة إن المستخدم بيتكلم عن صورة. «غير/عدل» لازم تكون كلمة لوحدها
// عشان «صغير» أو «تعديل» ميتحسبوش إشارة لصورة.
const PHOTO_REF = /صورت|صور(ة|ه)|هدوم|ملابس|طلّعني|(?<![\u0621-\u064A])(غيّر|غير|عدّل|عدل|بدّل|بدل)(?![\u0621-\u064A])/i;

export async function runAgent({ user, text, media = null, channel = 'telegram', quoted = null }) {
  // لو المستخدم بيرد على رسالة، بنحط نصها في نفس الرسالة اللي بتتخزن عشان
  // الموديل يعرف هو بيرد على إيه — مش بس يشوف نص الرد الجديد.
  const baseText = media?.storeText || text;
  const storedText = quoted
    ? `[ردًا على الرسالة دي: "${String(quoted).slice(0, 600)}"]\n${baseText}`
    : baseText;

  // حصة الرسايل اليومية: بنتحقق قبل ما ننده الموديل، فالحصة الخلصانة ما بتكلفش فلوس.
  const quota = await checkQuota(user, 'messages', user.timezone || config.timezone);
  if (!quota.allowed) {
    await saveMessage(user.id, 'assistant', quota.message);
    return quota.message;
  }
  await recordUsage(user.id, 'messages', user.timezone || config.timezone);

  // صورة قديمة بعتها المستخدم قبل كده: بنرفعها مع الطلب الحالي لو الرسالة
  // بتشاور عليها، عشان الموديل يبقى شايفها فعلًا. الرسالة الجديدة مالهاش صورة،
  // ولو سيبناها كده الموديل هيتكلم كأنه شايفها وهو مش شايف حاجة.
  let effectiveMedia = media;
  if (!effectiveMedia) {
    try {
      const { recentMedia } = await import('./media-store.js');
      const last = await recentMedia(user.id, { kind: 'photo', minutes: 120 });
      if (last && PHOTO_REF.test(String(text || ''))) {
        effectiveMedia = {
          parts: [
            { type: 'text', text: 'دي آخر صورة بعتها المستخدم في المحادثة. بص عليها قبل أي رد.' },
            { type: 'inline', mimeType: last.mime || 'image/jpeg', data: Buffer.from(last.bytes).toString('base64') },
          ],
        };
      }
    } catch {
      // لو مفيش وسائط أو حصل خطأ، بنكمل عادي من غير صورة.
    }
  }

  if (!backfilled) {
    backfilled = true;
    backfillUser(user.id).catch(() => {});
  }
  const inboundId = await saveMessage(user.id, 'user', storedText, { kind: media?.kind || 'text' });
  // فهرسة الرسالة في الخلفية: ما تستناش الرد عشان الذاكرة ما تبطّأش الرد.
  if (storedText && String(storedText).trim().length > 20) {
    indexChunk({ userId: user.id, source: 'message', refId: String(Date.now()), content: storedText })
      .catch(() => {});
  }

  const allowedLinks = new Set();
  allowTelegramLink(allowedLinks, RAFIQ_WEB);
  for (let step = 0; step < config.maxToolSteps; step += 1) {
    const messages = await loadHistory(user.id);
    const system = await systemPrompt(user, storedText, channel);
    let reply = await llm.complete({
      system,
      messages,
      tools: toolDefinitionsFor(user),
      media: step === 0 ? effectiveMedia : null,
    });

    if (reply.toolCalls?.length) {
      // نص فاضي مع أدوات = سطر ربط داخلي مش رسالة للمستخدم: بنعلّمه
      // kind='tool_call' عشان ما يتحسبش رسالة ولا يظهر كفقاعة فاضية في الأدمن.
      await saveMessage(user.id, 'assistant', reply.text || '', {
        toolCalls: reply.toolCalls,
        kind: String(reply.text || '').trim() ? undefined : 'tool_call',
      });
      for (const call of reply.toolCalls) {
        const result = await runTool(call.name, call.args || {}, user);
        if (result?.ok === false) {
          logger.warn('tool returned error', {
            source: 'agent.tool',
            tool: call.name,
            user_id: user.id,
            error: result.error,
          });
        }
        if (result?.ok !== false && !result?.blocked) {
          allowTelegramLink(allowedLinks, result?.url);
          allowTelegramLink(allowedLinks, result?.pr_url);
          if (call.name === 'web_search' && Array.isArray(result?.results)) {
            for (const item of result.results) allowTelegramLink(allowedLinks, item?.url);
          }
        }
        await saveMessage(user.id, 'tool', JSON.stringify(result), {
          toolCallId: call.id,
          toolName: call.name,
        });
      }
      continue;
    }

    let repairFailed = false;
    // One repair, with no tools: a greeting is not an answer, and retrying
    // must not re-run reminders, expenses, or any other action from this turn.
    if (!reply.blocked && !reply.fallback && needsDirectAnswer(baseText, reply.text)) {
      const repaired = await llm.complete({
        system: system + '\nالرد الأول كان تحية أو عرض مساعدة عام. جاوب آخر سؤال بإجابة مباشرة ومحددة. استخدم فقط النتائج المتاحة، ماتنفذش أدوات، ولو المعلومة مش متاحة قول كده.',
        messages,
        media: step === 0 ? effectiveMedia : null,
      }).catch(() => null);
      repairFailed = !repaired || repaired.fallback || repaired.blocked || repaired.toolCalls?.length || !repaired.text?.trim() || needsDirectAnswer(baseText, repaired.text);
      if (!repairFailed) reply = repaired;
      logger.info('direct answer repair', { source: 'agent.direct', channel, inbound_id: inboundId, repaired: !repairFailed });
    }
    const text = repairFailed ? 'ماقدرتش أوصل لإجابة واضحة لسؤالك دلوقتي.' : (reply.text || '').trim();
    const formatted = channel === 'telegram' ? telegramPlainLinks(text, allowedLinks) : text;
    const finalText = formatted || 'مقدرتش أطلع رد دلوقتي. جرب تاني.';
    if (reply.blocked) {
      logger.warn('model blocked the prompt', { source: 'agent', reason: reply.blocked, user_id: user.id });
    }
    // لو أداة بعتت وسيط (صورة معدّلة)، العلامة بتتحط قبل النص عشان
    // الصورة تظهر في الشات على الويب.
    const outboundText = user.pendingMediaMarker ? `${user.pendingMediaMarker}${finalText}` : finalText;
    const outboundId = await saveMessage(user.id, 'assistant', outboundText);
    await query("UPDATE messages SET read_at = now() WHERE user_id = $1 AND id = $2 AND role = 'user'", [user.id, inboundId]).catch(() => {});
    // Keep only turn IDs and outcome, never conversation text or provider secrets.
    if (channel === 'web') logger.info('web chat turn finished', {
      source: 'agent.web', inbound_id: inboundId, outbound_id: outboundId,
      provider: reply.provider, history_size: messages.length,
      outcome: repairFailed ? 'repair_failed' : reply.fallback ? 'provider_fallback' : reply.blocked ? 'blocked' : formatted ? 'model' : 'empty_reply',
    });
    return finalText;
  }

  const fallback = 'الموضوع أخد خطوات أكتر من المسموح. وضّح طلبك في سطر واحد وأنا أنفذه.';
  await saveMessage(user.id, 'assistant', fallback);
  return fallback;
}

