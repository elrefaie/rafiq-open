// صور من Pollinations: مجاني ومن غير مفتاح. بنبني رابط الصورة ونبعته لتليجرام
// على طول (تليجرام بيجيب الصورة بنفسه)، فمفيش بايتات بتتحمل عندنا.
import { config } from '../config.js';
import { sendPhoto } from '../telegram-api.js';

export function imageUrl(prompt, { width = 1024, height = 1024, seed = null } = {}) {
  const text = String(prompt || '').trim().slice(0, 300);
  if (!text) return null;
  const params = new URLSearchParams({
    width: String(Math.min(Math.max(Number(width) || 1024, 256), 1536)),
    height: String(Math.min(Math.max(Number(height) || 1024, 256), 1536)),
    nologo: 'true',
  });
  if (seed !== null && seed !== undefined && seed !== '') params.set('seed', String(seed));
  return `${config.images.baseUrl}/${encodeURIComponent(text)}?${params.toString()}`;
}

export async function imageTool(args = {}, user = {}) {
  const url = imageUrl(args.prompt, { width: args.width, height: args.height, seed: args.seed });
  if (!url) return { ok: false, error: 'محتاج وصف للصورة.' };

  // بنتأكد إن الخدمة ردت بصورة قبل ما نقول للمستخدم إن الصورة جاهزة.
  const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(60_000) });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !type.startsWith('image/')) {
    // المجاني على Pollinations: صورة واحدة كل ٤٥ ثانية للشبكة الواحدة.
    if (res.status === 402) {
      return {
        ok: false,
        error: 'خدمة الصور المجانية مسموحة صورة واحدة كل ٤٥ ثانية، والحد مستهلك دلوقتي. جرّب بعد شوية صغيرة.',
      };
    }
    return { ok: false, error: `خدمة الصور ردت ${res.status}. جرّب تاني بعد شوية.` };
  }

  if (user.chat_id) {
    await sendPhoto(user.chat_id, url, args.caption || '');
  }
  return { ok: true, url, text: 'الصورة جاهزة وبعتهالك.' };
}
