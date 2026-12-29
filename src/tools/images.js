// Images from Pollinations: free and with no key. The image URL is built and sent to Telegram
// straight away (Telegram fetches the image itself), so no bytes are downloaded here.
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
  if (!url) return { ok: false, error: 'An image description is needed.' };

  // The service is checked to have answered with an image before the user is told it is ready.
  const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(60_000) });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !type.startsWith('image/')) {
    // The free tier on Pollinations: one image every 45 seconds per network.
    if (res.status === 402) {
      return {
        ok: false,
        error: 'The free image service allows one image every 45 seconds, and that limit is used up right now. Try again in a moment.',
      };
    }
    return { ok: false, error: `The image service returned ${res.status}. Try again in a moment.` };
  }

  if (user.chat_id) {
    await sendPhoto(user.chat_id, url, args.caption || '');
  }
  return { ok: true, url, text: 'The image is ready and has been sent.' };
}
