// Meetings: we accept a recording (or recording chunks), transcribe it, attribute each line
// to a speaker, allow naming the speakers once, and then produce a summary and action points.
//
// The constraints we work inside:
// - Entirely free: Gemini on the free plan. That is why we split the audio into chunks
//   (~10 minutes) instead of sending a whole hour in one request, and we process one chunk at a time.
// - Speaker separation from a single microphone is never guaranteed. The model gives each voice a number
//   (S1, S2, ...) and we pass the known names to later chunks so it keeps
//   the same numbering; the user then gives them their real names.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { postJson } from './llm/fetch-retry.js';
import { isOwnerName, ownerAliases, ownerIdentityHint } from './identity.js';
import { addMeetingTasks } from './tasks.js';

const run = promisify(execFile);

export const TMP_ROOT = path.join(os.tmpdir(), 'rafiq-meetings');
export const MAX_CHUNK_BYTES = 24 * 1024 * 1024; // one recording chunk
export const MAX_UPLOAD_BYTES = 120 * 1024 * 1024; // a recording uploaded in one go
const SEGMENT_SECONDS = 600; // 10 minutes per chunk
const MAX_CHUNKS = 60; // about 10 hours at most

function dirFor(meetingId) {
  return path.join(TMP_ROOT, String(meetingId));
}

function fileFor(meetingId, idx) {
  return path.join(dirFor(meetingId), `chunk-${String(idx).padStart(3, '0')}.bin`);
}

// ---------- A Gemini call that returns JSON ----------

function parseJsonLoose(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

// The model chain: if the primary model returns 503 (load) or 429 (free quota),
// we try the next one right away instead of losing the chunk.
function modelChain() {
  const list = [config.meeting.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite'];
  return [...new Set(list.filter(Boolean))];
}

async function geminiJson({ system, parts, maxOutputTokens = 8192, timeoutMs = 240_000 }) {
  const { apiKey, baseUrl } = config.llm.gemini;
  let lastError = null;
  for (const model of modelChain()) {
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens },
    };
    const res = await postJson(url, { headers: { 'x-goog-api-key': apiKey }, body, timeoutMs }, { retries: 2 });
    if (!res.ok) {
      lastError = new Error(`Gemini ${model} ${res.status}: ${String(res.raw || '').slice(0, 200)}`);
      if ([400, 404].includes(res.status)) continue; // the model does not support this shape
      continue;
    }
    try {
      return parseResponse(res.raw);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Gemini will not answer');
}

// A call that returns plain text (no JSON mode) - used as a fallback if the model
// returned empty JSON, so the whole chunk is not lost.
async function geminiText({ system, parts, maxOutputTokens = 4096, timeoutMs = 240_000 }) {
  const { apiKey, baseUrl } = config.llm.gemini;
  let lastError = null;
  for (const model of modelChain()) {
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0, maxOutputTokens },
    };
    const res = await postJson(url, { headers: { 'x-goog-api-key': apiKey }, body, timeoutMs }, { retries: 2 });
    if (!res.ok) {
      lastError = new Error(`Gemini ${model} ${res.status}: ${String(res.raw || '').slice(0, 200)}`);
      continue;
    }
    try {
      const data = JSON.parse(res.raw);
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('')
        .trim();
      if (text) return text;
      lastError = new Error(`Gemini ${model}: empty reply`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Gemini will not answer');
}

function parseResponse(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Gemini returned something that is not JSON');
  }
  const cand = data?.candidates?.[0];
  const text = (cand?.content?.parts || [])
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('');
  const parsed = parseJsonLoose(text);
  if (!parsed) {
    throw new Error(`The model reply is not JSON (${cand?.finishReason || '?'}): ${text.slice(0, 200)}`);
  }
  return parsed;
}

// ---------- Transcription ----------

const TRANSCRIBE_SYSTEM = `You transcribe a meeting recording of people sitting in the same room. The meeting may be in Egyptian Arabic, formal Arabic, English or Chinese (Mandarin), and the language can change inside the meeting.
Your job: write everything that was said word for word **in its own original language** (no translation in this step), and attribute each sentence to the speaker who said it.

Rules you must follow:
- Use the same speaker name for the same voice across the whole recording: S1, S2, S3...
- If there are many voices, do not create more than 6 speakers unless it is clearly more.
- A short sentence where you are unsure who said it: keep it with the last speaker you heard.
- Unclear speech: write [unclear] instead of guessing.
- No translation, no explanation and no commentary on the recording.
- Do not summarise or shorten: the transcript must cover everything said.`;

function normalizeSpeaker(value, fallback) {
  const text = String(value || '').trim().toUpperCase();
  const match = /^S?(\d{1,2})$/.exec(text);
  if (match) return `S${Number(match[1])}`;
  if (/^[A-Z]$/.test(text)) return `S${text.charCodeAt(0) - 64}`;
  return fallback;
}

async function transcribeChunk({ audio, mimeType, knownVoices }) {
  const guide = knownVoices.length
    ? `Speakers known so far in this meeting:\n${JSON.stringify(knownVoices)}\nIf you hear these same voices use the same names, and give any new voice S${knownVoices.length + 1} or the next number.`
    : 'This is the start of the meeting, start numbering from S1.';
  const parts = [
    { inlineData: { mimeType: mimeType || 'audio/webm', data: audio.toString('base64') } },
    {
      text: `${guide}

Return JSON only, in exactly this shape:
{"lang":"ar|en|zh|other","segments":[{"start":0.0,"end":3.4,"speaker":"S1","text":"the sentence as it was said, in its own language"}],"voices":[{"speaker":"S1","gender":"male|female","desc":"a short description of the voice (male/female, deep/light, slow/fast)"}]}
lang is the main spoken language in this chunk. Time is in seconds from the start of the chunk. If the chunk is empty or has no understandable speech, return {"lang":"ar","segments":[],"voices":[]}.`,
    },
  ];
  let data = await geminiJson({ system: TRANSCRIBE_SYSTEM, parts, maxOutputTokens: 16384 });
  let rawSegments = Array.isArray(data.segments) ? data.segments : [];
  const usable = rawSegments.some((item) => String(item?.text || '').trim());
  if (!usable) {
    // The model sometimes returns empty lines (text: null). A second attempt with a clearer request
    // instead of losing the whole chunk.
    const retryParts = [
      parts[0],
      { text: `${guide}\n\nImportant: you must write the text of every sentence in the text field. Never return an empty text.\n\nReturn JSON only in this shape:\n{"segments":[{"start":0.0,"end":3.4,"speaker":"S1","text":"the sentence as it was said"}],"voices":[{"speaker":"S1","gender":"male|female","desc":"a short description of the voice"}]}` },
    ];
    data = await geminiJson({ system: TRANSCRIBE_SYSTEM, parts: retryParts, maxOutputTokens: 16384 });
    rawSegments = Array.isArray(data.segments) ? data.segments : [];
    const stillEmpty = !rawSegments.some((item) => String(item?.text || '').trim());
    if (stillEmpty) {
      // Last resort: a plain text transcript. We lose speaker separation in this chunk only,
      // and that is better than losing the whole chunk.
      const plain = await geminiText({ system: TRANSCRIBE_SYSTEM, parts: [parts[0], { text: 'Transcribe this recording as plain text, one sentence per line, with no JSON.' }] });
      logger.warn('meeting chunk used plain transcript fallback', {
        source: 'meetings.transcribe',
        chars: plain.length,
      });
      const plainSegments = plain
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({ start: 0, end: 0, speaker: 'S1', text: line }));
      return { segments: plainSegments, voices: [], lang: 'ar' };
    }
  }
  let last = 'S1';
  const segments = [];
  for (const item of rawSegments) {
    const text = String(item?.text || '').trim();
    if (!text) continue;
    const speaker = normalizeSpeaker(item?.speaker, last);
    last = speaker;
    segments.push({
      start: Number(item?.start) || 0,
      end: Number(item?.end) || 0,
      speaker,
      text,
    });
  }
  const voices = (Array.isArray(data.voices) ? data.voices : [])
    .map((v) => ({
      speaker: normalizeSpeaker(v?.speaker, 'S1'),
      gender: String(v?.gender || '').trim() || null,
      desc: String(v?.desc || '').trim() || null,
    }))
    .filter((v) => v.speaker);
  const lang = /^(ar|en|zh|other)$/.test(String(data.lang || '')) ? String(data.lang) : 'ar';
  return { segments, voices, lang };
}

// Translation of the transcript: done once for every chunk that is not English, and stored
// next to the original text on the same line so the page can show both.
const TRANSLATE_SYSTEM = `You translate a meeting transcript into clear English.
Requirement: a faithful line-by-line translation of what was said, with no summary, no explanation and no additions.
Numbers, names and terms are written as they are, and a technical term may stay in its original language in brackets.`;

async function translateSegments(segments) {
  if (!segments.length) return segments;
  const numbered = segments.map((seg, i) => `${i + 1}. ${seg.text}`).join('\n');
  const data = await geminiJson({
    system: TRANSLATE_SYSTEM,
    parts: [{ text: `Translate these lines into English, and Return JSON only in this shape:\n{"lines":[{"i":1,"ar":"the translation"}]}\n\n${numbered}` }],
    maxOutputTokens: 16384,
  });
  const map = new Map((Array.isArray(data.lines) ? data.lines : []).map((line) => [Number(line.i), String(line.ar || '').trim()]));
  return segments.map((seg, i) => ({ ...seg, ar: map.get(i + 1) || null }));
}


// ---------- Long silences ----------

// We detect silences longer than 20 seconds and cut them before transcription so a
// coffee break does not become an hour of dead audio. What is removed is recorded so we can show it in the text.
const SILENCE_DB = -32;
const SILENCE_MIN = 20;

// The real audio duration - used to clamp the model timings, because the model
// sometimes returns an end beyond the file itself (especially with long silences).
async function probeDuration(filePath) {
  try {
    const { stderr } = await run(ffmpegPath, ['-hide_banner', '-i', filePath, '-f', 'null', '-'], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
    const match = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(stderr || ''));
    if (!match) return null;
    const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : null;
  } catch {
    return null;
  }
}

async function detectSilence(filePath) {
  try {
    const { stderr } = await run(
      ffmpegPath,
      ['-hide_banner', '-nostats', '-i', filePath, '-af', `silencedetect=noise=${SILENCE_DB}dB:d=${SILENCE_MIN}`, '-f', 'null', '-'],
      { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
    );
    const gaps = [];
    let start = null;
    for (const line of String(stderr || '').split('\n')) {
      const s1 = /silence_start: (-?[\d.]+)/.exec(line);
      if (s1) start = Number(s1[1]);
      const s2 = /silence_end: ([\d.]+)/.exec(line);
      if (s2 && start !== null) {
        const end = Number(s2[1]);
        if (end - start >= SILENCE_MIN) gaps.push({ start, end });
        start = null;
      }
    }
    return gaps;
  } catch {
    return [];
  }
}

// We build a new file with the speech only, and return where each silence sits in the trimmed file.
async function trimSilence(filePath, gaps, outPath) {
  if (!gaps.length) return null;
  const probe = await run(ffmpegPath, ['-hide_banner', '-i', filePath, '-f', 'null', '-'], { maxBuffer: 4 * 1024 * 1024 }).catch(() => null);
  const durMatch = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(probe?.stderr || ''));
  const total = durMatch ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]) : gaps[gaps.length - 1].end;
  const keeps = [];
  let cursor = 0;
  for (const gap of gaps) {
    if (gap.start > cursor + 0.5) keeps.push([cursor, gap.start]);
    cursor = gap.end;
  }
  if (total > cursor + 0.5) keeps.push([cursor, total]);
  if (!keeps.length) return null;
  const filters = keeps.map(([a, b], i) => `[0:a]atrim=start=${a.toFixed(2)}:end=${b.toFixed(2)},asetpts=PTS-STARTPTS[a${i}]`).join(';');
  const concat = keeps.map((_, i) => `[a${i}]`).join('') + `concat=n=${keeps.length}:v=0:a=1[out]`;
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', filePath, '-filter_complex', `${filters};${concat}`, '-map', '[out]', '-ac', '1', '-ar', '16000', '-b:a', '32k', outPath], { timeout: 300_000 });
  // Position of each silence in the trimmed file = the total speech before it
  const markers = [];
  let removed = 0;
  for (const gap of gaps) {
    const before = keeps.filter(([a]) => a < gap.start).reduce((sum, [a, b]) => sum + (b - a), 0);
    markers.push({ at: Number(before.toFixed(2)), sec: Math.round(gap.end - gap.start) });
    removed += gap.end - gap.start;
  }
  return { markers, removed };
}

// ---------- Chunks and processing ----------

// A default title with the date and time: the owner will not type a title (everything is automatic),
// so without it every meeting would have the same name in the list.
function defaultTitle() {
  try {
    const stamp = new Intl.DateTimeFormat('ar-EG', {
      timeZone: config.timezone || 'Africa/Cairo',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
    return `Meeting ${stamp}`;
  } catch {
    return `Meeting ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  }
}

export async function createMeeting(userId, title) {
  const clean = String(title || '').trim().slice(0, 120);
  const { rows } = await query(
    `INSERT INTO meetings (user_id, title, status) VALUES ($1, $2, 'recording')
     RETURNING id, title, status, created_at`,
    [userId, clean || defaultTitle()],
  );
  return rows[0];
}

export async function getMeeting(userId, id) {
  const { rows } = await query('SELECT * FROM meetings WHERE id = $1 AND user_id = $2', [Number(id) || 0, userId]);
  return rows[0] || null;
}

export async function listMeetings(userId, limit = 30) {
  const { rows } = await query(
    `SELECT id, title, status, duration_sec, chunk_count, summary, error, created_at
       FROM meetings WHERE user_id = $1 ORDER BY id DESC LIMIT $2`,
    [userId, Math.min(Number(limit) || 30, 100)],
  );
  return rows;
}

export async function meetingSpeakers(meetingId) {
  const { rows } = await query(
    'SELECT label, name, gender, voice FROM meeting_speakers WHERE meeting_id = $1 ORDER BY label',
    [meetingId],
  );
  return rows;
}

// The speaker names from the last meeting where they were set - so the next meeting can offer them
// as a one-tap suggestion (the order is a guess and the user confirms it).
export async function lastSpeakerNames(userId, excludeMeetingId) {
  const { rows } = await query(
    `SELECT s.label, s.name FROM meeting_speakers s
       JOIN meetings m ON m.id = s.meeting_id
      WHERE m.user_id = $1 AND m.id <> $2 AND s.name IS NOT NULL AND s.name <> ''
      ORDER BY m.id DESC, s.label
      LIMIT 12`,
    [userId, Number(excludeMeetingId) || 0],
  );
  if (!rows.length) return [];
  const byMeeting = new Map();
  for (const row of rows) {
    if (!byMeeting.has(row.label)) byMeeting.set(row.label, row.name);
  }
  return [...byMeeting.entries()].map(([label, name]) => ({ label, name })).sort((a, b) => a.label.localeCompare(b.label, 'en'));
}

export async function meetingChunks(meetingId) {
  const { rows } = await query(
    'SELECT idx, status, segments, voices, gaps, duration_sec, error FROM meeting_chunks WHERE meeting_id = $1 ORDER BY idx',
    [meetingId],
  );
  return rows;
}

async function knownVoicesFor(meetingId) {
  const { rows } = await query(
    'SELECT label, name, gender, voice FROM meeting_speakers WHERE meeting_id = $1 ORDER BY label',
    [meetingId],
  );
  return rows.map((r) => ({ speaker: r.label, gender: r.gender, desc: r.voice }));
}

export async function addChunk(meetingId, idx, buffer, mimeType) {
  const n = Number(idx) || 0;
  if (!Number.isFinite(n) || n < 1 || n > MAX_CHUNKS) throw new Error('The chunk number is wrong');
  if (!buffer || !buffer.length) throw new Error('The chunk is empty');
  if (buffer.length > MAX_CHUNK_BYTES) throw new Error('The chunk is larger than the limit');
  await fs.mkdir(dirFor(meetingId), { recursive: true });
  const file = fileFor(meetingId, n);
  await fs.writeFile(file, buffer);
  await query(
    `INSERT INTO meeting_chunks (meeting_id, idx, bytes, mime, file_path, status)
     VALUES ($1,$2,$3,$4,$5,'pending')
     ON CONFLICT (meeting_id, idx) DO UPDATE
       SET bytes = EXCLUDED.bytes, mime = EXCLUDED.mime, file_path = EXCLUDED.file_path,
           status = 'pending', error = NULL, segments = NULL`,
    [meetingId, n, buffer.length, String(mimeType || 'audio/webm').slice(0, 80), file],
  );
  await query(
    `UPDATE meetings SET chunk_count = (SELECT count(*) FROM meeting_chunks WHERE meeting_id = $1),
       updated_at = now() WHERE id = $1`,
    [meetingId],
  );
  kick();
  return n;
}

// A full recording file (from a phone recorder, for example): we split it locally into 10-minute parts,
// and then each part follows the same path. ffmpeg ships with the package, so there is nothing to install.
export async function addUpload(meetingId, sourcePath) {
  await fs.mkdir(dirFor(meetingId), { recursive: true });
  const pattern = path.join(dirFor(meetingId), 'seg-%03d.mp3');
  try {
    await run(
      ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000',
        '-b:a', '32k', '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-reset_timestamps', '1', pattern],
      { timeout: 600_000, maxBuffer: 8 * 1024 * 1024 },
    );
  } catch (err) {
    throw new Error(`I cannot read this audio file (${String(err.message || err).slice(0, 120)})`);
  }
  const names = (await fs.readdir(dirFor(meetingId))).filter((f) => /^seg-\d+\.mp3$/.test(f)).sort();
  if (!names.length) throw new Error('There is no audio in the file');
  if (names.length > MAX_CHUNKS) throw new Error('The recording is longer than the allowed limit');
  const existing = await query('SELECT coalesce(max(idx), 0) AS max FROM meeting_chunks WHERE meeting_id = $1', [meetingId]);
  let idx = Number(existing.rows[0].max) || 0;
  for (const name of names) {
    const full = path.join(dirFor(meetingId), name);
    const buffer = await fs.readFile(full);
    idx += 1;
    await fs.writeFile(fileFor(meetingId, idx), buffer);
    await query(
      `INSERT INTO meeting_chunks (meeting_id, idx, bytes, mime, file_path, status)
       VALUES ($1,$2,$3,'audio/mpeg',$4,'pending')
       ON CONFLICT (meeting_id, idx) DO UPDATE
         SET bytes = EXCLUDED.bytes, mime = EXCLUDED.mime, file_path = EXCLUDED.file_path,
             status = 'pending', error = NULL, segments = NULL`,
      [meetingId, idx, buffer.length, fileFor(meetingId, idx)],
    );
    await fs.rm(full, { force: true });
  }
  await query(
    `UPDATE meetings SET chunk_count = (SELECT count(*) FROM meeting_chunks WHERE meeting_id = $1),
       updated_at = now() WHERE id = $1`,
    [meetingId],
  );
  kick();
  return names.length;
}

export async function finishRecording(meetingId) {
  await query(
    "UPDATE meetings SET status = 'transcribing', updated_at = now() WHERE id = $1 AND status = 'recording'",
    [meetingId],
  );
  kick();
}

// Temporary errors (the model is loaded or the free quota is used up): the chunk is deferred and retried
// a little later instead of being counted as a permanent failure.
function isTransient(err) {
  const text = String(err?.message || err || '');
  return /\b(429|500|502|503|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded/i.test(text);
}

async function processChunk(row) {
  try {
    let buffer = null;
    try {
      buffer = await fs.readFile(row.file_path);
    } catch {
      throw new Error('The audio file is gone (the server was restarted)');
    }
    const known = await knownVoicesFor(row.meeting_id);
    const { rows: meetingRows } = await query('SELECT trim_silence FROM meetings WHERE id = $1', [row.meeting_id]);
    const trimEnabled = meetingRows[0] ? meetingRows[0].trim_silence !== false : true;
    // Silence trimming is optional. When it is off, the chunk goes to the model as it is.
    let audio = buffer;
    let gaps = [];
    if (trimEnabled && buffer.length > 200 * 1024) {
      const found = await detectSilence(row.file_path);
      if (found.length) {
        const trimmedPath = `${row.file_path}.trim.mp3`;
        try {
          const trimmed = await trimSilence(row.file_path, found, trimmedPath);
          if (trimmed) {
            audio = await fs.readFile(trimmedPath);
            gaps = trimmed.markers;
            await fs.rm(trimmedPath, { force: true }).catch(() => {});
          }
        } catch (err) {
          logger.warn('silence trim failed', err, { source: 'meetings.silence', meeting_id: row.meeting_id, idx: row.idx });
        }
      }
    }
    const { segments, voices, lang } = await transcribeChunk({
      audio,
      mimeType: gaps.length ? 'audio/mpeg' : row.mime,
      knownVoices: known,
    });
    // The audio duration actually sent to the model (trimmed or original)
    let audioDuration = null;
    try {
      const tmp = `${row.file_path}.dur.mp3`;
      await fs.writeFile(tmp, audio);
      audioDuration = await probeDuration(tmp);
      await fs.rm(tmp, { force: true }).catch(() => {});
    } catch {
      audioDuration = null;
    }
    let finalSegments = segments;
    if (lang !== 'ar' && segments.length) {
      try {
        finalSegments = await translateSegments(segments);
      } catch (err) {
        logger.warn('meeting translation failed', err, { source: 'meetings.translate', meeting_id: row.meeting_id, idx: row.idx });
      }
    }
    await query(
      "UPDATE meeting_chunks SET status = 'done', segments = $2, voices = $3, lang = $4, gaps = $5, duration_sec = $6, error = NULL WHERE id = $1",
      [row.id, JSON.stringify(finalSegments), JSON.stringify(voices), lang, JSON.stringify(gaps), audioDuration],
    );
    await query(
      `UPDATE meetings SET lang = coalesce(lang, $2), updated_at = now() WHERE id = $1`,
      [row.meeting_id, lang],
    );
    // We keep the original audio (until the periodic cleanup removes it) so the user can
    // go back to it and reprocess without trimming. Nothing is deleted after transcription.
    await saveVoices(row.meeting_id, voices);
    logger.info('meeting chunk transcribed', {
      source: 'meetings.transcribe',
      meeting_id: row.meeting_id,
      idx: row.idx,
      segments: finalSegments.length,
      lang,
    });
  } catch (err) {
    const message = String(err?.message || err).slice(0, 400);
    const attempts = Number(row.attempts || 0) + 1;
    if (isTransient(err) && attempts < 6) {
      await query(
        "UPDATE meeting_chunks SET status = 'pending', attempts = $2, error = $3 WHERE id = $1",
        [row.id, attempts, message],
      ).catch(() => {});
      logger.warn('meeting chunk deferred (transient)', err, {
        source: 'meetings.transcribe', meeting_id: row.meeting_id, idx: row.idx, attempts,
      });
      return { deferred: true };
    }
    await query("UPDATE meeting_chunks SET status = 'failed', attempts = $2, error = $3 WHERE id = $1", [row.id, attempts, message]).catch(() => {});
    logger.warn('meeting chunk failed', err, { source: 'meetings.transcribe', meeting_id: row.meeting_id, idx: row.idx, attempts });
  }
  return {};
}

// We collect the voice descriptions from every chunk into the speakers table.
async function saveVoices(meetingId, voices) {
  for (const voice of voices) {
    await query(
      `INSERT INTO meeting_speakers (meeting_id, label, gender, voice) VALUES ($1,$2,$3,$4)
       ON CONFLICT (meeting_id, label) DO UPDATE
         SET gender = coalesce(meeting_speakers.gender, EXCLUDED.gender),
             voice = coalesce(meeting_speakers.voice, EXCLUDED.voice)`,
      [meetingId, voice.speaker, voice.gender, voice.desc],
    ).catch(() => {});
  }
}

// ---------- Assembly and analysis ----------

export function speakerName(speakers, label) {
  const row = speakers.find((s) => s.label === label);
  return (row && row.name && row.name.trim()) || label;
}

export async function buildTranscript(meetingId) {
  const [chunks, speakers] = await Promise.all([meetingChunks(meetingId), meetingSpeakers(meetingId)]);
  const lines = [];
  let offset = 0;
  let duration = 0;
  for (const chunk of chunks) {
    const segments = Array.isArray(chunk.segments) ? chunk.segments : [];
    const gaps = (Array.isArray(chunk.gaps) ? chunk.gaps : []).slice().sort((a, b) => a.at - b.at);
    let gapIndex = 0;
    let lastEnd = 0;
    for (const seg of segments) {
      const name = speakerName(speakers, seg.speaker);
      // A silence was removed: we put a marker where it was in the transcript
      while (gapIndex < gaps.length && Number(seg.start) >= Number(gaps[gapIndex].at)) {
        lines.push({ kind: 'gap', sec: Number(gaps[gapIndex].sec) || 0, at: Math.round(offset) });
        gapIndex += 1;
      }
      lines.push({
        speaker: seg.speaker,
        name,
        text: seg.text,
        ar: seg.ar || null,
        at: Math.round(offset + (Number(seg.start) || 0)),
      });
      lastEnd = Math.max(lastEnd, Number(seg.end) || 0);
    }
    while (gapIndex < gaps.length) {
      lines.push({ kind: 'gap', sec: Number(gaps[gapIndex].sec) || 0, at: Math.round(offset) });
      gapIndex += 1;
    }
    // The model timings are clamped to the real audio duration of the chunk
    const cap = Number(chunk.duration_sec) || 0;
    offset += cap ? Math.min(lastEnd, cap) : lastEnd;
    duration = offset;
    offset += 2; // a small gap between chunks
  }
  return { lines, duration, chunks, speakers };
}

async function finalizeMeeting(meetingId) {
  const { lines, duration, speakers } = await buildTranscript(meetingId);
  const failed = await query(
    "SELECT count(*)::int AS n FROM meeting_chunks WHERE meeting_id = $1 AND status = 'failed'",
    [meetingId],
  );
  const { rows: gapRows } = await query(
    `SELECT coalesce(sum(gap)::int, 0) AS gap FROM (
       SELECT jsonb_array_elements(coalesce(gaps, '[]'::jsonb))->>'sec' AS sec,
              (jsonb_array_elements(coalesce(gaps, '[]'::jsonb))->>'sec')::int AS gap
         FROM meeting_chunks WHERE meeting_id = $1) t`,
    [meetingId],
  ).catch(() => ({ rows: [{ gap: 0 }] }));
  await query(
    `UPDATE meetings SET status = 'analyzing', duration_sec = $2, chunk_count = $3,
       gap_sec = $5, error = $4, updated_at = now() WHERE id = $1`,
    [
      meetingId,
      Math.round(duration),
      (await meetingChunks(meetingId)).length,
      failed.rows[0].n ? `${failed.rows[0].n} chunks were not transcribed` : null,
      Number(gapRows[0]?.gap) || 0,
    ],
  );
  if (!lines.length) {
    await query("UPDATE meetings SET status = 'failed', error = 'no understandable speech in the recording', updated_at = now() WHERE id = $1", [meetingId]);
    return;
  }
  logger.info('meeting finalized', { source: 'meetings.finalize', meeting_id: meetingId, lines: lines.length, speakers: speakers.length });
}

// Name scrubbing: any form of the account owner name that the model writes in the analysis becomes
// a pronoun. The rule: no name appears to a user who did not confirm it - and the summary and points are
// model text, so they always pass through this scrubbing whatever it wrote. A direct address to the owner becomes
// "you", and so does any other mention, so the sentence stays natural.
function aliasPattern(alias, vocative) {
  const map = {}; // English names have no letter variants to fold
  const body = [...alias]
    .map((ch) => (map[ch] || ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + '[\u064B-\u0652\u0670\u0640]*')
    .join('');
  const lead = vocative ? '(?:hey\\s+)' : '';
  return new RegExp(`(^|[\\s(\\["',])(?:${lead})${body}(?=$|[\\s)\\]"',]|[.;:!?-])`, 'giu');
}

export function scrubOwnerNames(value) {
  let out = String(value || '');
  if (!out.trim()) return out;
  const aliases = ownerAliases().filter(Boolean).sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    const latin = /[a-z]/i.test(alias);
    out = out.replace(aliasPattern(alias, true), '$1you');
    out = out.replace(aliasPattern(alias, false), '$1you');
  }
  return out
    .replace(/\(\s*you\s*\)/g, 'you')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const ANALYSIS_SYSTEM = `You analyse a meeting transcript for the person who owns the meeting.
Your job: summarise the most important things said, pull out the points that were discussed, and say for each point whether it carries specific work that has to be done (actionable) or is just talk, information or opinion.
Stay honest: if a point is general or just an opinion, mark it not actionable. If it holds a commitment, a task or a decision that needs a step, mark it actionable.
Write in clear, plain English, brief and concrete, with no exaggeration and no filler.`;

function transcriptText(lines, speakers) {
  // The analysis runs on the English translation when there is one, and otherwise on the original text.
  return lines
    .map((line) => `[${Math.floor(line.at / 60)}:${String(line.at % 60).padStart(2, '0')}] ${speakerName(speakers, line.speaker)}: ${line.ar || line.text}`)
    .join('\n');
}

async function analyzeMeeting(meetingId) {
  const { lines, speakers } = await buildTranscript(meetingId);
  if (!lines.length) {
    await query("UPDATE meetings SET status = 'failed', error = 'no understandable speech in the recording', updated_at = now() WHERE id = $1", [meetingId]);
    return;
  }
  const text = transcriptText(lines, speakers);
  const who = speakers.map((s) => ({ label: s.label, name: speakerName(speakers, s.label), voice: s.voice }));
  const prompt = `${ownerIdentityHint()}

And this is the list of speakers in the meeting:
${JSON.stringify(who)}

And this is the full meeting transcript:
"""
${text.slice(0, 120000)}
"""

Return JSON only in this shape:
{
 "summary": "a summary of 4 to 8 lines: the subject, what was decided, and what is still open",
 "points": [
   {"text":"the point in your own short words","speaker":"the name of the speaker who said it","kind":"decision|action|info|risk","actionable":true,"why":"why it is actionable or not","owner":"who owns it if mentioned, otherwise empty","due":"the due date if mentioned, otherwise empty"}
 ],
 "decisions": ["the decisions that were made"],
 "open": ["what still needs a decision or follow-up"]
}
5 to 25 points, most important first, and every point must come from what was actually said in the meeting, not from you.
Name rules (very important):
- Never write the meeting owner name anywhere (not the summary, not the points, not the decisions). If they said it, write "you" or "the meeting owner".
- Only the speaker names in the list above exist. Never invent a name for a speaker or write a name you heard in the speech.`;
  const data = await geminiJson({
    system: ANALYSIS_SYSTEM,
    parts: [{ text: prompt }],
    maxOutputTokens: 16384,
  });
  // Only confirmed names exist. Any other name the model wrote by itself
  // is removed, and the speaker stays with their number.
  const confirmed = new Set(speakers.map((sp) => speakerName(speakers, sp.label)).filter(Boolean));
  const confirmedLabels = new Set(speakers.map((sp) => sp.label));
  const cleanName = (value) => {
    const text = String(value || '').trim();
    if (!text) return '';
    if (confirmedLabels.has(text.toUpperCase())) return text.toUpperCase();
    return confirmed.has(text) ? text : '';
  };
  const points = (Array.isArray(data.points) ? data.points : []).map((p) => {
    const speaker = cleanName(p?.speaker);
    let owner = cleanName(p?.owner);
    // "I" only counts when the speaker is confirmed to be the account owner - not from a model guess.
    const mine = isOwnerName(speaker);
    if (mine) owner = 'you';
    else if (isOwnerName(owner)) owner = '';
    return {
      text: scrubOwnerNames(String(p?.text || '').trim()),
      speaker,
      kind: ['decision', 'action', 'info', 'risk'].includes(String(p?.kind)) ? String(p.kind) : 'info',
      actionable: Boolean(p?.actionable),
      why: scrubOwnerNames(String(p?.why || '').trim()),
      owner,
      due: String(p?.due || '').trim(),
      mine,
    };
  }).filter((p) => p.text);
  const analysis = {
    summary: scrubOwnerNames(String(data.summary || '').trim()),
    points,
    decisions: (Array.isArray(data.decisions) ? data.decisions : []).map((x) => scrubOwnerNames(String(x).trim())).filter(Boolean),
    open: (Array.isArray(data.open) ? data.open : []).map((x) => scrubOwnerNames(String(x).trim())).filter(Boolean),
    at: new Date().toISOString(),
  };
  await query(
    "UPDATE meetings SET status = 'ready', summary = $2, analysis = $3, error = NULL, updated_at = now() WHERE id = $1",
    [meetingId, analysis.summary, JSON.stringify(analysis)],
  );
  // Commitments that belong to the account owner become tasks in Rafiq (once per point).
  try {
    const { rows: ownerRows } = await query(
      `SELECT m.user_id FROM meetings m WHERE m.id = $1`,
      [meetingId],
    );
    const userId = ownerRows[0]?.user_id;
    if (userId) {
      const added = await addMeetingTasks(userId, meetingId, points);
      if (added) logger.info('meeting tasks created', { source: 'meetings.tasks', meeting_id: meetingId, added });
    }
  } catch (err) {
    logger.warn('meeting tasks failed', err, { source: 'meetings.tasks', meeting_id: meetingId });
  }

  logger.info('meeting analyzed', { source: 'meetings.analyze', meeting_id: meetingId, points: points.length });
}

export async function renameSpeakers(meetingId, mapping) {
  for (const [label, name] of Object.entries(mapping || {})) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!/^S\d{1,2}$/.test(label)) continue;
    await query(
      `INSERT INTO meeting_speakers (meeting_id, label, name) VALUES ($1,$2,$3)
       ON CONFLICT (meeting_id, label) DO UPDATE SET name = EXCLUDED.name`,
      [meetingId, label, clean || null],
    );
  }
  await query("UPDATE meetings SET status = 'analyzing', updated_at = now() WHERE id = $1 AND status <> 'recording'", [meetingId]);
  kick();
}

export async function deleteMeeting(userId, meetingId) {
  await query('DELETE FROM meetings WHERE id = $1 AND user_id = $2', [Number(meetingId) || 0, userId]);
  await fs.rm(dirFor(meetingId), { recursive: true, force: true }).catch(() => {});
}

// Reprocessing from the original audio: every chunk goes back to pending and the audio stays as it is.
// trim=false means no silence trimming - the full path with nothing removed.
// The state of the original audio: we ask the disk, not the database, because /tmp is wiped on any redeploy
// while the file_path columns stay behind. The page uses this so it does not show a dead button.
export async function audioStatus(meetingId) {
  const { rows } = await query(
    'SELECT idx, file_path FROM meeting_chunks WHERE meeting_id = $1 AND file_path IS NOT NULL ORDER BY idx',
    [meetingId],
  );
  const missing = [];
  for (const row of rows) {
    try {
      await fs.access(row.file_path);
    } catch {
      missing.push(row.idx);
    }
  }
  return { total: rows.length, missing, ok: rows.length > 0 && missing.length === 0 };
}

export async function reprocessMeeting(meetingId, { trim = true } = {}) {
  const { rows } = await query(
    `SELECT count(*)::int AS total FROM meeting_chunks WHERE meeting_id = $1`,
    [meetingId],
  );
  if (!rows[0]?.total) return { ok: false, error: 'No audio chunks are stored for this meeting.' };
  // The file_path column stays in the database even after the file itself is gone (a redeploy
  // wipes /tmp). So we check the files on disk first: without that check
  // we would clear the summary and the points and then every chunk would fail, losing a healthy meeting.
  const audio = await audioStatus(meetingId);
  if (!audio.total) return { ok: false, error: 'The original audio is gone (the server was redeployed).' };
  if (audio.missing.length) {
    return {
      ok: false,
      error: audio.missing.length === audio.total
        ? 'The original audio is gone from the server (removed after a redeploy or after 48 hours), so it cannot be reprocessed. The summary and points you have are the last sound version.'
        : `The original audio is incomplete: ${audio.missing.length} of ${audio.total} chunks are missing. We will not reprocess, so the current transcript is not lost.`,
    };
  }
  await query(
    `UPDATE meetings SET trim_silence = $2, status = 'transcribing', summary = NULL, analysis = NULL,
       error = NULL, analysis_attempts = 0, gap_sec = 0, updated_at = now() WHERE id = $1`,
    [meetingId, trim],
  );
  await query(
    `UPDATE meeting_chunks SET status = 'pending', segments = NULL, voices = NULL, gaps = NULL,
       error = NULL, attempts = 0 WHERE meeting_id = $1`,
    [meetingId],
  );
  kick();
  return { ok: true };
}

// The original audio is kept for up to 48 hours (with a size cap), then removed automatically.
export async function pruneAudio({ keepHours = 48, maxMb = 600 } = {}) {
  try {
    const { rows } = await query(
      `SELECT id FROM meetings
        WHERE created_at < now() - ($1 || ' hours')::interval AND status IN ('ready','failed')`,
      [String(keepHours)],
    );
    for (const row of rows) await fs.rm(dirFor(row.id), { recursive: true, force: true }).catch(() => {});
    // Size cap: the oldest is removed first
    const { rows: dirs } = await query(
      "SELECT id FROM meetings WHERE status IN ('ready','failed') ORDER BY id DESC",
    );
    let total = 0;
    const limit = maxMb * 1024 * 1024;
    for (const row of dirs) {
      const dir = dirFor(row.id);
      let size = 0;
      try {
        const names = await fs.readdir(dir);
        for (const name of names) {
          const st = await fs.stat(path.join(dir, name)).catch(() => null);
          if (st) size += st.size;
        }
      } catch {
        continue;
      }
      total += size;
      if (total > limit) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (err) {
    logger.warn('audio prune failed', err, { source: 'meetings.prune' });
  }
}

export async function requeue(meetingId) {
  await query("UPDATE meetings SET status = 'transcribing', updated_at = now() WHERE id = $1", [meetingId]);
  kick();
}

// ---------- The background loop ----------

let pumping = false;
let kickTimer = null;

export function kick() {
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    pump().catch((err) => logger.warn('meetings pump failed', err, { source: 'meetings.pump' }));
  }, 200);
}

export async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const { rows } = await query(
        `SELECT c.* FROM meeting_chunks c JOIN meetings m ON m.id = c.meeting_id
          WHERE c.status = 'pending' AND m.status IN ('recording','transcribing')
          ORDER BY c.meeting_id, c.idx LIMIT 1`,
      );
      if (!rows.length) break;
      const result = await processChunk(rows[0]);
      if (result && result.deferred) {
        // We wait a minute before retrying, so we do not hit the model while it is loaded.
        setTimeout(() => kick(), 60_000);
        break;
      }
    }
    const { rows: toMerge } = await query(
      `SELECT m.id FROM meetings m
        WHERE m.status = 'transcribing'
          AND NOT EXISTS (SELECT 1 FROM meeting_chunks c WHERE c.meeting_id = m.id AND c.status = 'pending')`,
    );
    for (const row of toMerge) await finalizeMeeting(row.id);

    const { rows: toAnalyze } = await query(
      "SELECT id, analysis_attempts FROM meetings WHERE status = 'analyzing' ORDER BY id LIMIT 3",
    );
    let deferred = false;
    for (const row of toAnalyze) {
      try {
        await analyzeMeeting(row.id);
      } catch (err) {
        const message = String(err?.message || err).slice(0, 300);
        const attempts = Number(row.analysis_attempts || 0) + 1;
        if (isTransient(err) && attempts < 6) {
          await query(
            "UPDATE meetings SET analysis_attempts = $2, error = $3, updated_at = now() WHERE id = $1",
            [row.id, attempts, message],
          ).catch(() => {});
          deferred = true;
          logger.warn('meeting analysis deferred (transient)', err, { source: 'meetings.analyze', meeting_id: row.id, attempts });
        } else {
          await query("UPDATE meetings SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [row.id, message]).catch(() => {});
          logger.warn('meeting analysis failed', err, { source: 'meetings.analyze', meeting_id: row.id });
        }
      }
    }
    if (deferred) setTimeout(() => kick(), 60_000);
    pruneAudio().catch(() => {});
  } finally {
    pumping = false;
  }
}

// On every start: any meeting that was transcribing when the process restarted is resumed.
export async function resumeOnBoot() {
  await query(
    "UPDATE meeting_chunks SET status = 'failed', error = 'the server restarted before transcription' WHERE status = 'pending' AND file_path IS NOT NULL AND created_at < now() - interval '1 hour'",
  ).catch(() => {});
  pruneAudio().catch(() => {});
  kick();
}