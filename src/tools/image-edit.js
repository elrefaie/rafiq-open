// تعديل صورة المستخدم: بياخد آخر صورة بعتها كمرجع + وصف التعديل، ويرجّع
// صورة جديدة في نفس الشات. الموديل FLUX.2 [klein] 4B على Cloudflare Workers AI
// (خطة Workers Free: 10,000 Neuron في اليوم، وتعديل صورة 1 ميجابكسل ≈ 104 Neuron).
// الـbody لازم multipart/form-data — JSON بيرجع 5006 "required properties at '/' are 'multipart'".
import { config } from '../config.js';
import { logger } from '../logger.js';
import { recentMedia, mediaMarker, saveMedia } from '../media-store.js';
import { recordUsage, usageToday } from '../usage.js';
import { shrinkImage } from '../media.js';
import { callTelegramFile } from '../telegram-api.js';

// الموديلات بالترتيب اللي بنجرب بيه. الأول هو اللي ظاهر في كتالوج حساب
// Cloudflare (JSON + صور مرجعية)، والتاني القديم (multipart) كاحتياطي.
export const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
export const FALLBACK_MODEL = 'black-forest-labs/flux-3-image-klein';
export const DEFAULT_DAILY_CAP = 20;

export function cloudflareReady() {
  return Boolean(config.llm?.cloudflare?.apiKey && config.llm?.cloudflare?.accountId);
}

export function dailyCap() {
  const value = Number(config.limits?.imageEdits);
  return value > 0 ? value : DEFAULT_DAILY_CAP;
}

function endpointFor(model) {
  const account = config.llm.cloudflare.accountId;
  const base = String(config.llm.cloudflare.baseUrl || '').replace(/\/v1\/?$/, '');
  // baseUrl في الإعدادات بينتهي بـ/ai/v1، فبعد شيل /v1 بيفضل .../ai ونضيف عليه /run.
  return `${base}/run/${model}`;
}

async function postJson(model, payload) {
  return fetch(endpointFor(model), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.llm.cloudflare.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120_000),
  });
}

async function postMultipart(model, { bytes, mime, prompt, width, height }) {
  const form = new FormData();
  form.append('prompt', String(prompt || '').slice(0, 800));
  form.append('input_image_0', new Blob([bytes], { type: mime || 'image/jpeg' }), 'input.jpg');
  if (width) form.append('width', String(width));
  if (height) form.append('height', String(height));
  return fetch(endpointFor(model), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.llm.cloudflare.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
}

function classify(res, errText) {
  if (res.status === 429 || /quota|rate limit|exceeded|neurons/i.test(errText)) return 'quota';
  // Cloudflare بيرفض الناتج بجملة "Your output has been flagged" — ده رفض محتوى مش عطل.
  if (/nsfw|safety|blocked|refus|flagged|content policy/i.test(errText)) return 'refused';
  if (res.status === 404 || /not found|no such model|does not exist/i.test(errText)) return 'model-missing';
  return 'failed';
}

// بيرجّع {ok:true, bytes, mime, model} أو {ok:false, errorKind, message, attempts}
// errorKind: 'no-credentials' | 'quota' | 'refused' | 'model-missing' | 'failed'
export async function editImage({ bytes, mime, prompt, width, height } = {}) {
  if (!cloudflareReady()) return { ok: false, errorKind: 'no-credentials' };
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, errorKind: 'failed', message: 'محتاج وصف التعديل.' };
  if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, errorKind: 'failed', message: 'مفيش صورة مرجعية.' };

  const b64 = bytes.toString('base64');
  const type = mime || 'image/jpeg';
  const attempts = [
    // اللي اتأكد بنداء حقيقي إنه شغال على الحساب ده: multipart + input_image_0.
    { model: MODEL, kind: 'multipart', run: () => postMultipart(MODEL, { bytes, mime: type, prompt: text, width, height }) },
    // بديل لو الموديل ده اتقفل يوم من الأيام: الكتالوج بيعرضه بـJSON وصور مرجعية.
    { model: FALLBACK_MODEL, kind: 'json-data-uri', run: () => postJson(FALLBACK_MODEL, { prompt: text.slice(0, 800), images: [`data:${type};base64,${b64}`], resolution: '1k' }) },
    { model: FALLBACK_MODEL, kind: 'json-base64', run: () => postJson(FALLBACK_MODEL, { prompt: text.slice(0, 800), images: [b64], resolution: '1k' }) },
  ];

  const tried = [];
  let lastKind = 'failed';
  let lastMessage = '';
  for (const attempt of attempts) {
    let res;
    try {
      res = await attempt.run();
    } catch (err) {
      tried.push({ model: attempt.model, kind: attempt.kind, error: String(err?.message || err).slice(0, 120) });
      lastMessage = String(err?.message || err).slice(0, 120);
      continue;
    }
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    const errText = JSON.stringify(data?.errors || data?.error || raw.slice(0, 300));
    if (res.ok && data?.success) {
      const out = data?.result?.image || data?.result?.images?.[0] || null;
      if (out && typeof out === 'string') {
        const buf = Buffer.from(String(out).replace(/^data:image\/\w+;base64,/, ''), 'base64');
        if (buf.length) {
          logger.info('image edit ok', { source: 'tools.image_edit', model: attempt.model, kind: attempt.kind, bytes: buf.length });
          return { ok: true, bytes: buf, mime: 'image/jpeg', model: attempt.model, kind: attempt.kind };
        }
      }
      tried.push({ model: attempt.model, kind: attempt.kind, status: res.status, error: 'no image in response' });
      lastMessage = 'رد من غير صورة.';
      continue;
    }
    lastKind = classify(res, errText);
    lastMessage = `${res.status} ${errText}`.slice(0, 240);
    tried.push({ model: attempt.model, kind: attempt.kind, status: res.status, kindError: lastKind, error: errText.slice(0, 160) });
    // لو الحصة خلصت أو الموديل رفض، مفيش فايدة من تجربة شكل تاني.
    if (lastKind === 'quota' || lastKind === 'refused') break;
  }

  logger.warn('image edit failed', { source: 'tools.image_edit', errorKind: lastKind, attempts: tried });
  return { ok: false, errorKind: lastKind, message: lastMessage, attempts: tried };
}

export async function editPhotoTool(args = {}, user = {}) {
  const prompt = String(args.prompt || args.edit || '').trim();
  if (!prompt) return { ok: false, error: 'محتاج وصف التعديل.' };

  const cap = dailyCap();
  const used = Number((await usageToday(user.id, user.timezone || config.timezone).catch(() => ({}))).image_edits || 0);
  if (used >= cap) {
    return { ok: false, errorKind: 'quota', error: 'تعديل الصور النهاردة وصل للحد. جرّب تاني بكرة.' };
  }

  // ساعتين زي إعادة إرفاق الصورة مع الرسائل النصية، عشان لو المستخدم طلب
  // التعديل بعد ما بعت الصورة بفترة قصيرة الأداة تلاقيها.
  const last = await recentMedia(user.id, { kind: 'photo', minutes: 120 }).catch((err) => {
    logger.warn('recentMedia failed', { source: 'tools.image_edit', error: String(err?.message || err).slice(0, 200) });
    return null;
  });
  if (!last) {
    logger.warn('no recent photo', { source: 'tools.image_edit', user_id: user.id });
    return { ok: false, errorKind: 'no-photo', error: 'مفيش صورة مرفقة. اطلب من المستخدم يبعتها تاني.' };
  }
  logger.info('photo edit start', {
    source: 'tools.image_edit',
    user_id: user.id,
    bytes: Buffer.from(last.bytes || []).length,
    mime: last.mime || null,
    used_edits: used,
  });

  const input = await shrinkImage(Buffer.from(last.bytes));
  const result = await editImage({
    bytes: input,
    mime: last.mime || 'image/jpeg',
    prompt,
    width: Number(args.width) || undefined,
    height: Number(args.height) || undefined,
  });

  if (!result.ok) {
    const messages = {
      quota: 'حد تعديل الصور خلص دلوقتي، والبديل إني أعملك صورة مشهد من غير وشك.',
      refused: 'الموديل رفض يعدّل الصورة دي.',
      'no-credentials': 'خدمة تعديل الصور مش متظبطة.',
      'model-missing': 'موديل تعديل الصور مش متاح على الحساب.',
      failed: 'تعديل الصورة فشل لأن خدمة Cloudflare ردت بخطأ غير متوقع. جرّب تاني بعد شوية، ولو استمر الإرسال اطلب تعديل أبسط أو ابعت صورة أصغر.',
    };
    return { ok: false, errorKind: result.errorKind, error: messages[result.errorKind] || messages.failed };
  }

  const mediaId = await saveMedia(user.id, { kind: 'photo', mime: result.mime, bytes: result.bytes });
  if (user.chat_id) {
    await callTelegramFile('sendPhoto', { chat_id: user.chat_id, caption: String(args.caption || '').slice(0, 900) }, {
      field: 'photo',
      buffer: result.bytes,
      mime: result.mime,
      name: 'edited.jpg',
    }).catch(() => null);
  }
  // العلامة بتتحط قبل نص الرد عشان الصورة تظهر في الشات على الويب.
  if (mediaId && typeof user === 'object') user.pendingMediaMarker = mediaMarker(mediaId, 'photo');
  await recordUsage(user.id, 'image_edits', user.timezone || config.timezone).catch(() => null);
  return { ok: true, text: 'الصورة المعدّلة جاهزة وبعتهالك.' };
}
