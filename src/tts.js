// Rafiq's voice: Gemini TTS returns raw PCM inside inlineData, and Telegram wants OGG/Opus
// for it to show up as a voice note. The sample rate and channel count are read from the
// mimeType that actually came back (24k/mono is not assumed), and the conversion uses the
// ffmpeg-static that ships with the package, so nothing is installed on the server. If the
// conversion fails the PCM is wrapped in WAV and sent with sendAudio instead of losing the audio.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { config } from './config.js';
import { logger } from './logger.js';

const run = promisify(execFile);

// The response looks like: audio/L16;codec=pcm;rate=24000 (sometimes channels=1)
export function parseAudioMime(mimeType) {
  const value = String(mimeType || '');
  const rateMatch = /rate=(\d+)/i.exec(value);
  const channelsMatch = /channels=(\d+)/i.exec(value);
  return {
    rate: rateMatch ? Number(rateMatch[1]) : null,
    channels: channelsMatch ? Number(channelsMatch[1]) : 1,
    mimeType: value,
  };
}

// Simple WAV: a 44-byte header plus the bytes. This is the fallback if ffmpeg fails.
export function pcmToWav(pcm, { rate = 24000, channels = 1 } = {}) {
  const header = Buffer.alloc(44);
  const byteRate = rate * channels * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// The TTS model name: if the settings do not pin one it is taken from Gemini's own model list,
// so a name Google may change is not hardcoded.
let cachedModel = null;

export async function resolveTtsModel() {
  if (config.tts.model) return config.tts.model;
  if (cachedModel) return cachedModel;
  const { apiKey, baseUrl } = config.llm.gemini;
  const res = await fetch(`${baseUrl}/models?pageSize=200`, {
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Gemini models ${res.status}: ${raw.slice(0, 200)}`);
  const list = JSON.parse(raw)?.models || [];
  const names = list
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((name) => /tts/i.test(name));
  if (!names.length) throw new Error('No TTS model on this Gemini account');
  // flash is cheaper and faster than pro, with the same quality for short text like a news summary.
  cachedModel = names.find((name) => /flash/i.test(name)) || names[0];
  logger.info('tts model resolved', { source: 'tts', model: cachedModel });
  return cachedModel;
}

export async function synthesizePcm(text) {
  const { apiKey, baseUrl } = config.llm.gemini;
  if (!apiKey) throw new Error('No Gemini key for speech');
  const model = await resolveTtsModel();
  const body = {
    contents: [{ role: 'user', parts: [{ text: String(text).slice(0, 4000) }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: config.tts.voice } },
      },
    },
  };
  const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Gemini TTS ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw);
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const inline = parts.map((part) => part.inlineData).find((part) => part?.data);
  if (!inline) throw new Error('Gemini TTS returned no audio');
  const pcm = Buffer.from(inline.data, 'base64');
  const parsed = parseAudioMime(inline.mimeType);
  const rate = parsed.rate || 24000;
  if (!parsed.rate) {
    logger.warn('tts mimeType without a rate, used 24000', {
      source: 'tts',
      mimeType: parsed.mimeType,
    });
  }
  logger.info('tts audio', {
    source: 'tts',
    model,
    mimeType: parsed.mimeType,
    rate,
    channels: parsed.channels,
    bytes: pcm.length,
  });
  return { pcm, rate, channels: parsed.channels, mimeType: parsed.mimeType, model };
}

export async function pcmToOggOpus(pcm, { rate = 24000, channels = 1 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rafiq-tts-'));
  const src = join(dir, 'in.pcm');
  const out = join(dir, 'out.ogg');
  try {
    await writeFile(src, pcm);
    await run(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 's16le', '-ar', String(rate), '-ac', String(channels), '-i', src,
      '-c:a', 'libopus', '-b:a', '48k', '-f', 'ogg', '-y', out,
    ], { timeout: 120_000 });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Runtime self-check for speech: is ffmpeg-static present in the image and executable, and
// does the TTS model actually resolve. The result is stored in settings so it shows for the owner
// in /web/admin, so there is no need to log into the server.
export async function ttsSelfTest() {
  const result = { ffmpeg: false, ffmpegPath: String(ffmpegPath || ''), model: null, error: null, at: new Date().toISOString() };
  try {
    if (!ffmpegPath) throw new Error('ffmpeg-static is missing');
    const { stdout } = await run(ffmpegPath, ['-version'], { timeout: 20_000 });
    result.ffmpeg = /ffmpeg version/i.test(String(stdout || ''));
    if (!result.ffmpeg) throw new Error('ffmpeg does not execute');
  } catch (err) {
    result.error = `ffmpeg: ${String(err.message || err).slice(0, 160)}`;
    return result;
  }
  try {
    result.model = await resolveTtsModel();
  } catch (err) {
    result.error = `tts: ${String(err.message || err).slice(0, 160)}`;
  }
  return result;
}

// A full speech test: it really generates a short text and converts it, so the owner can confirm
// speech works on the server, not just that the files exist.
export async function ttsFullTest() {
  const base = await ttsSelfTest();
  if (!base.ffmpeg || !base.model) return { ...base, synthesis: false };
  try {
    const speech = await synthesizePcm('Rafiq voice test.');
    const ogg = await pcmToOggOpus(speech.pcm, speech);
    return {
      ...base,
      synthesis: true,
      seconds: Number((speech.pcm.length / (speech.rate * speech.channels * 2)).toFixed(2)),
      rate: speech.rate,
      channels: speech.channels,
      oggBytes: ogg.length,
      at: new Date().toISOString(),
    };
  } catch (err) {
    return { ...base, synthesis: false, error: `tts: ${String(err.message || err).slice(0, 200)}`, at: new Date().toISOString() };
  }
}

function speechSeconds({ pcm, rate, channels }) {
  const bytesPerSample = 2 * (channels || 1);
  return Number((pcm.length / ((rate || 24000) * bytesPerSample)).toFixed(1));
}

// Result: { kind: 'voice', buffer } for a voice note, or { kind: 'audio', buffer }
// if the Opus conversion failed. It throws only when there is no audio at all.
export async function buildVoiceNote(text) {
  const speech = await synthesizePcm(text);
  try {
    const ogg = await pcmToOggOpus(speech.pcm, speech);
    return { kind: 'voice', buffer: ogg, rate: speech.rate, channels: speech.channels, seconds: speechSeconds(speech) };
  } catch (err) {
    logger.warn('ffmpeg Opus failed, sending WAV instead', err, { source: 'tts' });
    return {
      kind: 'audio',
      buffer: pcmToWav(speech.pcm, speech),
      rate: speech.rate,
      channels: speech.channels,
      seconds: speechSeconds(speech),
    };
  }
}
