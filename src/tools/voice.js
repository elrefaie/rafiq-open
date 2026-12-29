// The voice tool: turns text into a voice note and sends it on Telegram. The same path as the
// news digest (Gemini TTS + ffmpeg -> OGG/Opus), and if the conversion fails a WAV is sent.
import { buildVoiceNote } from '../tts.js';
import { sendAudio, sendVoice } from '../telegram-api.js';

export async function voiceTool(args = {}, user = {}) {
  const text = String(args.text || '').trim();
  if (!text) return { ok: false, error: 'The text to speak is needed.' };
  if (text.length > 1200) return { ok: false, error: 'The text is too long for one voice note. Shorten it.' };

  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'No chat is linked to that user.' };

  const note = await buildVoiceNote(text);
  // A mark on the turn: if the voice note was sent, the same words are not also sent as text.
  if (user && typeof user === 'object') user.voiceSentText = text;
  if (note.kind === 'voice') await sendVoice(chatId, note.buffer);
  else await sendAudio(chatId, note.buffer);
  return {
    ok: true,
    kind: note.kind,
    rate: note.rate,
    channels: note.channels,
    text: 'Voice note sent.',
  };
}
