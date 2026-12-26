// أداة الصوت: بتحوّل نص لفويس نوت بالعامية وتبعته على تليجرام. نفس مسار
// الأخبار (Gemini TTS + ffmpeg → OGG/Opus)، ولو التحويل فشل بيتبعت WAV.
import { buildVoiceNote } from '../tts.js';
import { sendAudio, sendVoice } from '../telegram-api.js';

export async function voiceTool(args = {}, user = {}) {
  const text = String(args.text || '').trim();
  if (!text) return { ok: false, error: 'محتاج النص اللي هيتقال في الفويس.' };
  if (text.length > 1200) return { ok: false, error: 'النص طويل على فويس واحد. قصّره شوية.' };

  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'مفيش شات مربوط بالمستخدم.' };

  const note = await buildVoiceNote(text);
  // علامة على الدور: لو الفويس اتبعت، مش هنبعت نفس الكلام مكتوب كمان.
  if (user && typeof user === 'object') user.voiceSentText = text;
  if (note.kind === 'voice') await sendVoice(chatId, note.buffer);
  else await sendAudio(chatId, note.buffer);
  return {
    ok: true,
    kind: note.kind,
    rate: note.rate,
    channels: note.channels,
    text: 'اتبعت فويس نوت.',
  };
}
