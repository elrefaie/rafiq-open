// Extracting text from a PDF with no libraries: the streams are decompressed and the text commands
// inside are read. This is not a replacement for a full PDF reader, but it opens large files instead
// of refusing them.
import zlib from 'node:zlib';

const MAX_STREAMS = 800;
const MAX_CHARS = 60_000;

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };

function decodeString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next >= '0' && next <= '7') {
      let oct = '';
      let j = i + 1;
      while (j < raw.length && oct.length < 3 && raw[j] >= '0' && raw[j] <= '7') { oct += raw[j]; j += 1; }
      out += String.fromCharCode(parseInt(oct, 8));
      i = j - 1;
      continue;
    }
    out += ESCAPES[next] ?? next;
    i += 1;
  }
  return out;
}

function utf16be(s) {
  let out = '';
  for (let i = 2; i + 1 < s.length; i += 2) {
    out += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1));
  }
  return out;
}

function fixString(s) {
  if (!s) return '';
  if (s.charCodeAt(0) === 0xfe && s.charCodeAt(1) === 0xff) return utf16be(s);
  return s;
}

// The page content is walked and the displayed strings are collected, and every new line becomes a line.
function textFromContent(stream) {
  const out = [];
  let i = 0;
  while (i < stream.length) {
    const ch = stream[i];
    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      let raw = '';
      while (j < stream.length && depth > 0) {
        const c = stream[j];
        if (c === '\\') { raw += c + (stream[j + 1] || ''); j += 2; continue; }
        if (c === '(') depth += 1;
        else if (c === ')') { depth -= 1; if (depth === 0) break; }
        raw += c;
        j += 1;
      }
      const txt = fixString(decodeString(raw));
      if (txt) out.push(txt, ' ');
      i = j + 1;
      continue;
    }
    if (ch === '<' && stream[i + 1] !== '<') {
      const end = stream.indexOf('>', i);
      if (end < 0) break;
      const hex = stream.slice(i + 1, end).replace(/[^0-9A-Fa-f]/g, '');
      let txt = '';
      for (let k = 0; k + 1 < hex.length; k += 2) txt += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
      txt = fixString(txt);
      if (txt) out.push(txt, ' ');
      i = end + 1;
      continue;
    }
    if (ch === 'T' && (stream[i + 1] === 'd' || stream[i + 1] === 'D' || stream[i + 1] === '*')) { out.push('\n'); i += 2; continue; }
    if (ch === 'E' && stream[i + 1] === 'T') { out.push('\n'); i += 2; continue; }
    i += 1;
  }
  return out.join('');
}

export function pdfToText(buffer, { maxChars = MAX_CHARS } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return { ok: false, text: '', streams: 0 };
  const latin = buffer.toString('latin1');
  const chunks = [];
  let streams = 0;
  let idx = 0;
  while (streams < MAX_STREAMS) {
    const s = latin.indexOf('stream', idx);
    if (s < 0) break;
    let start = s + 6;
    if (latin[start] === '\r') start += 1;
    if (latin[start] === '\n') start += 1;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    idx = end + 9;
    const raw = buffer.subarray(start, end);
    let data = null;
    try { data = zlib.inflateSync(raw); } catch { data = null; }
    if (!data) {
      const probe = raw.toString('latin1');
      if (probe.includes('BT') && (probe.includes('Tj') || probe.includes('TJ'))) data = raw;
    }
    streams += 1;
    if (!data) continue;
    const txt = textFromContent(data.toString('latin1'));
    if (txt && txt.trim()) chunks.push(txt);
    if (chunks.length > 400) break;
  }
  let text = chunks.join('\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const letters = (text.match(/[\p{L}\p{N}]/gu) || []).length;
  if (letters < 40 || letters / Math.max(1, text.length) < 0.3) return { ok: false, text: '', streams };
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n\n[The text is longer than this - these are the first ${maxChars} characters]`;
  return { ok: true, text, streams };
}
