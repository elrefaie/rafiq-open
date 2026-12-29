// Reading any link: r.jina.ai turns the page into plain text, free and with no key.
// Pages that need a sign-in or heavy JavaScript come back empty or nearly empty, so the user is
// told the truth instead of being handed an invented summary.
import { config } from '../config.js';

const MAX_CHARS = 6000;

export function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const WALL_HINTS =
  /(sign in to continue|please sign in|log in to continue|enable javascript|checking your browser|captcha)/i;

export async function readLink(rawUrl) {
  const url = normalizeUrl(rawUrl);
  if (!url) return { ok: false, error: 'The link is not clear. Send a full URL.' };

  const res = await fetch(`${config.links.readerBase}/${url}`, {
    headers: {
      // r.jina.ai returns plain text when text/plain is requested
      accept: 'text/plain',
      'user-agent': 'RafiqBot/1.0 (+https://example.com)',
    },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    // The request really went out: the reply has to state the status code and that it does not mean
    // the address is unreachable, so the model does not say "I can't reach it" about something it tried.
    return {
      ok: false,
      attempted: true,
      via: 'reader',
      status: res.status,
      error: `The request went out and came back with status ${res.status}. That means the page is protected or missing, not that the address is unreachable.`,
    };
  }

  const text = (await res.text()).trim();
  const thin = text.length < 400;
  const wall = WALL_HINTS.test(text.slice(0, 1500));
  if (!text || thin || wall) {
    return {
      ok: true,
      url,
      text: text.slice(0, MAX_CHARS),
      attempted: true,
      via: 'reader',
      status: res.status,
      blocked: true,
      note: 'This page needs a sign-in or relies on heavy JavaScript, so its content could not be read in full. Send the text or a screenshot and I will summarise it.',
    };
  }

  return { ok: true, url, text: text.slice(0, MAX_CHARS), blocked: false };
}
