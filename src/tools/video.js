// أداة الفيديو: بترندر الفيديو وبتبعته في الشات نفسه، مش بس لينك.
import { logger } from '../logger.js';
import { callTelegram } from '../telegram-api.js';
import { makeVideo, videoStatus } from '../video/index.js';

export async function videoTool(args = {}, ctx = {}) {
  const action = args.action === 'status' ? 'status' : 'make';

  if (action === 'status') {
    const result = await videoStatus({ provider: args.provider, id: args.id });
    if (!result.url) return { ok: true, ...result, note: 'لسه مش جاهز.' };
    await sendVideo(ctx, result.url);
    return { ok: true, ...result, sent: true };
  }

  const prompt = String(args.prompt || '').trim();
  if (!prompt) return { ok: false, error: 'محتاج وصف للفيديو (prompt).' };

  const result = await makeVideo({
    provider: args.provider,
    prompt,
    seconds: args.seconds,
    imageUrl: args.image_url || null,
  });

  const sent = await sendVideo(ctx, result.url);
  return { ok: true, ...result, sent };
}

// تليجرام بيحمّل الفيديو من اللينك بنفسه. لو الملف أكبر من ٢٠ ميجا بيرفض،
// فبنسيب اللينك في الرد بدل ما الفيديو يضيع.
async function sendVideo(ctx, url) {
  if (!ctx.chat_id) return false;
  try {
    await callTelegram('sendVideo', {
      chat_id: ctx.chat_id,
      video: url,
      caption: '🎬 فيديو من رفيق',
      supports_streaming: true,
    });
    return true;
  } catch (err) {
    logger.warn('could not send the video file, leaving the link', {
      source: 'tools.video',
      user_id: ctx.id,
      error: String(err).slice(0, 200),
    });
    return false;
  }
}
