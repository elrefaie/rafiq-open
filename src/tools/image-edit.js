// Editing the user's photo: takes the last photo they sent as a reference plus a description of
// the edit, and returns a new image in the same chat. The model is FLUX.2 [klein] 4B on Cloudflare
// Workers AI (Workers Free plan: 10,000 Neurons a day, and a 1-megapixel edit is about 104 Neurons).
// The body must be multipart/form-data - JSON returns 5006 "required properties at '/' are 'multipart'".
import { config } from '../config.js';
import { logger } from '../logger.js';
import { recentMedia, mediaMarker, saveMedia } from '../media-store.js';
import { recordUsage, usageToday } from '../usage.js';
import { shrinkImage } from '../media.js';
import { callTelegramFile } from '../telegram-api.js';

// The models in the order they are tried. The first is the one shown in the Cloudflare account
// catalog (JSON with reference images), and the older one (multipart) is the fallback.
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
  // baseUrl in the settings ends with /ai/v1, so after dropping /v1 what is left is .../ai and /run is appended.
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
  // Cloudflare rejects the output with "Your output has been flagged" - that is a content refusal, not an outage.
  if (/nsfw|safety|blocked|refus|flagged|content policy/i.test(errText)) return 'refused';
  if (res.status === 404 || /not found|no such model|does not exist/i.test(errText)) return 'model-missing';
  return 'failed';
}

// Returns {ok:true, bytes, mime, model} or {ok:false, errorKind, message, attempts}
// errorKind: 'no-credentials' | 'quota' | 'refused' | 'model-missing' | 'failed'
export async function editImage({ bytes, mime, prompt, width, height } = {}) {
  if (!cloudflareReady()) return { ok: false, errorKind: 'no-credentials' };
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, errorKind: 'failed', message: 'An edit description is needed.' };
  if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, errorKind: 'failed', message: 'There is no reference image.' };

  const b64 = bytes.toString('base64');
  const type = mime || 'image/jpeg';
  const attempts = [
    // The one confirmed by a real call on this account: multipart + input_image_0.
    { model: MODEL, kind: 'multipart', run: () => postMultipart(MODEL, { bytes, mime: type, prompt: text, width, height }) },
    // A replacement if that model is ever retired: the catalog lists it with JSON and reference images.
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
      lastMessage = 'A reply with no image.';
      continue;
    }
    lastKind = classify(res, errText);
    lastMessage = `${res.status} ${errText}`.slice(0, 240);
    tried.push({ model: attempt.model, kind: attempt.kind, status: res.status, kindError: lastKind, error: errText.slice(0, 160) });
    // If the quota is used up or the model refused, trying another shape is pointless.
    if (lastKind === 'quota' || lastKind === 'refused') break;
  }

  logger.warn('image edit failed', { source: 'tools.image_edit', errorKind: lastKind, attempts: tried });
  return { ok: false, errorKind: lastKind, message: lastMessage, attempts: tried };
}

export async function editPhotoTool(args = {}, user = {}) {
  const prompt = String(args.prompt || args.edit || '').trim();
  if (!prompt) return { ok: false, error: 'An edit description is needed.' };

  const cap = dailyCap();
  const used = Number((await usageToday(user.id, user.timezone || config.timezone).catch(() => ({}))).image_edits || 0);
  if (used >= cap) {
    return { ok: false, errorKind: 'quota', error: 'Image editing has hit today\'s limit. Try again tomorrow.' };
  }

  // Two hours, like re-attaching the photo with text messages, so a user who asks for the
  // edit a short while after sending the photo still has it found.
  const last = await recentMedia(user.id, { kind: 'photo', minutes: 120 }).catch((err) => {
    logger.warn('recentMedia failed', { source: 'tools.image_edit', error: String(err?.message || err).slice(0, 200) });
    return null;
  });
  if (!last) {
    logger.warn('no recent photo', { source: 'tools.image_edit', user_id: user.id });
    return { ok: false, errorKind: 'no-photo', error: 'No photo attached. Ask the user to send it again.' };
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
      quota: 'The image-edit limit is used up right now, and the alternative is a scene image without your face.',
      refused: 'The model refused to edit this image.',
      'no-credentials': 'The image editing service is not set up.',
      'model-missing': 'The image edit model is not available on this account.',
      failed: 'The image edit failed because Cloudflare returned an unexpected error. Try again in a moment, and if it keeps failing ask for a simpler edit or send a smaller image.',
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
  // The marker goes before the reply text so the image shows in the chat on the web.
  if (mediaId && typeof user === 'object') user.pendingMediaMarker = mediaMarker(mediaId, 'photo');
  await recordUsage(user.id, 'image_edits', user.timezone || config.timezone).catch(() => null);
  return { ok: true, text: 'The edited image is ready and has been sent.' };
}
