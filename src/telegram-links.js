export const RAFIQ_WEB = 'https://example.com';
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\(\s*<?(https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))*)>?(?:[ \t]+"[^"\n]*")?\s*\)/giu;
const WEB_URL = /https?:\/\/[^\s<>"'\[\]`\u200e\u200f\u202a-\u202e\u2066-\u2069]+/giu;

function urlKey(raw) {
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function allowTelegramLink(links, raw) {
  const key = typeof raw === 'string' && urlKey(raw);
  if (key) links.add(key);
}

function undress(raw) {
  let url = raw.replace(/[.,;!?،؛؟。]+$/u, '');
  while (url.endsWith(')') && (url.match(/\)/g)?.length || 0) > (url.match(/\(/g)?.length || 0)) url = url.slice(0, -1);
  return url.replace(/\*+$/u, '');
}

// Model replies use an allowlist. For app-generated messages, omit it and
// just put each HTTP(S) link on its own line for Telegram's URL detection.
export function telegramPlainLinks(value, allowed = null) {
  const text = String(value ?? '');
  if (!/https?:\/\//i.test(text)) return text;
  return text
    .replace(MARKDOWN_LINK, (_, label, url) => `${label} ${url}`)
    .replace(/<\s*(https?:\/\/[^<>\s]+)\s*>/giu, '$1')
    .replace(/\(\s*(https?:\/\/[^\s()]+)\s*\)/giu, '$1')
    .replace(WEB_URL, (raw, offset, source) => {
      const url = undress(raw);
      const key = urlKey(url);
      if (!key || (allowed && !allowed.has(key))) return '';
      const prefix = source.slice(0, offset).split('\n').at(-1).trim() ? '\n' : '';
      const suffix = source.slice(offset + raw.length).split('\n')[0].trim() ? '\n' : '';
      return `${prefix}${url}${suffix}`;
    })
    .split('\n')
    .map(line => line.trimEnd())
    .filter((line, i, lines) => line || (i > 0 && i < lines.length - 1 && lines[i - 1].trim()))
    .join('\n').trim();
}
