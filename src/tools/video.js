// The video tool: it renders the video and sends it in the chat itself, not just a link.
import { logger } from '../logger.js';
import { callTelegram } from '../telegram-api.js';
import { makeVideo, videoStatus } from '../video/index.js';

export async function videoTool(args = {}, ctx = {}) {
  const action = args.action === 'status' ? 'status' : 'make';

  if (action === 'status') {
    const result = await videoStatus({ provider: args.provider, id: args.id });
    if (!result.url) return { ok: true, ...result, note: 'Not ready yet.' };
    await sendVideo(ctx, result.url);
    return { ok: true, ...result, sent: true };
  }

  const prompt = String(args.prompt || '').trim();
  if (!prompt) return { ok: false, error: 'A video description is needed (prompt).' };

  const result = await makeVideo({
    provider: args.provider,
    prompt,
    seconds: args.seconds,
    imageUrl: args.image_url || null,
  });

  const sent = await sendVideo(ctx, result.url);
  return { ok: true, ...result, sent };
}

// Telegram downloads the video from the link itself. If the file is over 20 MB it refuses, so the
// link is left in the reply instead of losing the video.
async function sendVideo(ctx, url) {
  if (!ctx.chat_id) return false;
  try {
    await callTelegram('sendVideo', {
      chat_id: ctx.chat_id,
      video: url,
      caption: '🎬 A video from Rafiq',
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
