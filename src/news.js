// Short business news: we read business RSS feeds and pass them through a strict filter
// (plastics and their raw materials, the dollar and the exchange rate, energy) so the user is not drowned in general news.
// Every item is recorded once in news_items, so only new ones are sent.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { parseRss } from './jobs.js';

export const DEFAULT_KEYWORDS = [
  // Plastics and their raw materials
  'plastic',
  'polymer',
  'petrochemicals',
  'naphtha',
  'resin',
  'raw materials',
  'pp',
  'pe',
  'pvc',
  'pet',
  // The dollar and the pound
  'dollar',
  'pound',
  'exchange rate',
  'central bank',
  // Energy
  'energy',
  'electricity',
  'petroleum',
  'gas',
  'fuel',
  'diesel',
];

// Gold is excluded: the owner gets a separate gold reading twice a day, so it is not wanted here.
export const GOLD_WORDS = ['gold', 'bullion', 'ounce', 'karat'];

export function isGoldNews(item) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  return GOLD_WORDS.some((word) => haystack.includes(word.toLowerCase()));
}

// The strict bar: an item must carry a real material change - a number or a decision -
// and must not be daily market chatter or a tiny move.
const NUMBER = /[0-9]/;
const DECISION_WORDS = [
  'decision',
  'tariff',
  'customs duty',
  'customs duties',
  'central bank',
  'rate held',
  'rate hike',
  'rate cut',
  'government decision',
  'ministry',
  'authority',
  'contract',
  'supply',
];
const SMALL_MOVE = ['slight', 'slightly', 'modest', 'marginally', 'limited', 'stable'];

export function hasHardSignal(item) {
  const haystack = `${item.title} ${item.summary}`;
  if (NUMBER.test(haystack)) return true;
  return DECISION_WORDS.some((word) => haystack.includes(word));
}

// Daily exchange-rate updates are not news: we reject them unless they carry a decision.
const DAILY_PRICE = /(dollar price today|latest price update|live update|exchange rates today)/;

// Daily currency bulletins: "the euro slips in mid-session",
// "see the dollar rate at the banks". They flood the voice note and are not news,
// unless they carry a decision or a price for a raw material or product (like the price of a tonne of polyethylene).
const CURRENCY_QUOTE = /(dollar|euro|sterling|pound|dinar|riyal|dirham|yen|yuan|ruble|lira)\s+(price|rate)/i;
const CURRENCY_VS_POUND = /(dollar|euro|sterling|dinar|riyal|dirham).{0,30}(against the pound|at the banks|how much)/i;
const SESSION_TALK = /(mid|end of|start of)\s+(session|trading)/i;
const ROUND_THE_CLOCK = /around the clock/i;

export function isCurrencyRoundup(item) {
  const title = String(item.title || '').toLowerCase();
  if (DECISION_WORDS.some((word) => title.includes(word))) return false;
  // Gold has its own daily reading for the owner, so it is not removed here.
  if (GOLD_WORDS.some((word) => title.toLowerCase().includes(word.toLowerCase()))) return false;
  return CURRENCY_QUOTE.test(title)
    || CURRENCY_VS_POUND.test(title)
    || SESSION_TALK.test(title)
    || ROUND_THE_CLOCK.test(title);
}

export function isDailyPrice(item) {
  const title = String(item.title || '').toLowerCase();
  if (DECISION_WORDS.some((word) => title.includes(word))) return false;
  return DAILY_PRICE.test(title) || isCurrencyRoundup(item);
}

export function isNoise(item) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  return SMALL_MOVE.some((word) => haystack.includes(word));
}

export function matchesNews(item, keywords = DEFAULT_KEYWORDS) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  // The filter is strict: a word from the list is required, and a very short title is rejected (it usually is not news).
  if (String(item.title || '').trim().length < 15) return false;
  if (isNoise(item)) return false;
  if (isDailyPrice(item)) return false;
  // A topic word plus a hard signal (a number or a decision) is required
  if (!keywords.some((word) => haystack.includes(word.toLowerCase()))) return false;
  return hasHardSignal(item);
}

export async function fetchNewsFeeds(feeds = config.news.feeds) {
  const items = [];
  for (const url of feeds) {
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': 'RafiqBot/1.0 (+https://example.com)',
          accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
        },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        logger.error('news feed failed', new Error(`HTTP ${res.status}`), { source: 'news.fetch', url, status: res.status });
        continue;
      }
      items.push(...parseRss(await res.text()));
    } catch (err) {
      logger.error('news feed error', err, { source: 'news.fetch', url });
    }
  }
  return items;
}

export async function saveNewNews(items) {
  const fresh = [];
  for (const item of items) {
    const { rows } = await query(
      `INSERT INTO news_items (link, title, summary)
       VALUES ($1, $2, $3)
       ON CONFLICT (link) DO NOTHING
       RETURNING id, link, title, summary`,
      [item.link, item.title, item.summary || ''],
    );
    if (rows.length) fresh.push(rows[0]);
  }
  return fresh;
}

// Items recorded but not sent yet (sent as soon as the window opens).
export async function unsentNews(limit = 5) {
  const { rows } = await query(
    'SELECT id, title, link, summary FROM news_items WHERE sent_at IS NULL ORDER BY id ASC LIMIT $1',
    [Math.min(limit, 20)],
  );
  return rows;
}

// Old items are dropped: today voice note will not talk about a week-old item.
export const NEWS_MAX_AGE_HOURS = 48;

export async function expireOldNews(hours = NEWS_MAX_AGE_HOURS) {
  const age = String(Number(hours) || NEWS_MAX_AGE_HOURS);
  const { rowCount } = await query(
    `UPDATE news_items SET sent_at = now()
      WHERE sent_at IS NULL AND found_at < now() - ($1 || ' hours')::interval`,
    [age],
  );
  return rowCount || 0;
}

// Items recorded before the filter was tightened must not reach the voice note. We drop them at
// send time too, not only at record time, so the old stock never reaches the audio.
export async function pruneRejectedNews({ keywords = config.news.keywords, limit = 200 } = {}) {
  const { rows } = await query(
    'SELECT id, title, summary FROM news_items WHERE sent_at IS NULL ORDER BY id ASC LIMIT $1',
    [Math.min(Number(limit) || 200, 500)],
  );
  const rejected = rows.filter((row) => !matchesNews(row, keywords)).map((row) => row.id);
  if (!rejected.length) return 0;
  await markNewsSent(rejected);
  return rejected.length;
}

export async function markNewsSent(ids) {
  if (!ids.length) return 0;
  const { rowCount } = await query(
    'UPDATE news_items SET sent_at = now() WHERE id = ANY($1::bigint[]) AND sent_at IS NULL',
    [ids],
  );
  return rowCount;
}

// The item itself must be said, with the link as a source at the end - not a link alone.
export function formatNewsDigest(items) {
  const lines = ['📰 News for you', ''];
  for (const item of items.slice(0, 3)) {
    lines.push(`• ${item.title}`);
    const summary = String(item.summary || '').replace(/\s+/g, ' ').trim();
    if (summary) lines.push(summary.slice(0, 240));
    lines.push(`Source: ${item.link}`, '');
  }
  return lines.join('\n').trim();
}

// Item importance: a decision or a price figure matters more than a daily price bulletin.
// This number orders the voice note, so the most important is said first.
const PRICE_TITLE = /(price of (the )?(dollar|euro|pound|dinar|riyal|sterling|dirham)|mid-session|end of session|currency rates)/i;

export function newsImportance(item) {
  const haystack = `${item.title || ''} ${item.summary || ''}`;
  let score = 0;
  if (DECISION_WORDS.some((word) => haystack.includes(word))) score += 3;
  if (/%/.test(haystack)) score += 2;
  if (NUMBER.test(haystack)) score += 1;
  if (PRICE_TITLE.test(String(item.title || ''))) score -= 3;
  return score;
}

// A stable order: most important first, and on a tie the older one first (no item is forgotten).
export function rankNews(items) {
  return items
    .map((item, index) => ({ item, index, score: newsImportance(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

// Voice limits: shorter than a minute and a half, and at most the 6 most important items in one voice note.
export const VOICE_ITEMS_MAX = 6;
export const VOICE_SECONDS_MAX = 85;

// Cut at the last whole word: a word cut in the middle sounds bad when heard.
export function trimToWords(value, max) {
  const clean = String(value || '').trim();
  if (!max || clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const body = space > max * 0.6 ? cut.slice(0, space) : cut;
  return body.replace(/[\s,;:.!?-]+$/u, '').trim();
}

function spokenText(value, max = 0) {
  const clean = String(value || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[«»"'`•|*_#]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return max ? trimToWords(clean, max) : clean;
}

// The voice text: the most important items first, short sentences, with no links and no emoji.
// The real length is measured after generation in scheduler.js, and the cut follows that measurement.
export function newsVoiceScript(items) {
  const ranked = rankNews(items).slice(0, VOICE_ITEMS_MAX);
  if (!ranked.length) return '';
  const lines = ['News for you today.'];
  for (const item of ranked) {
    const title = spokenText(item.title);
    if (!title) continue;
    const firstSentence = String(item.summary || '')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!?])\s/)[0];
    // A long title is enough on its own; the detail is said only when there is room.
    const detail = title.length >= 90 ? '' : spokenText(firstSentence, 110);
    lines.push(detail && detail !== title ? `${title}. ${detail}` : title);
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

export async function checkNews({ feeds = config.news.feeds, keywords = config.news.keywords } = {}) {
  const items = await fetchNewsFeeds(feeds);
  const matching = items.filter((item) => matchesNews(item, keywords));
  const fresh = await saveNewNews(matching);
  if (fresh.length) logger.info('new news items', { source: 'news', count: fresh.length });
  // We record the result of every scan so we can tell a dead source from a scan where nothing passed the filter.
  const stats = {
    at: new Date().toISOString(),
    feeds: feeds.length,
    scanned: items.length,
    matching: matching.length,
    fresh: fresh.length,
  };
  await query(
    "INSERT INTO settings (key, value) VALUES ('news_scan', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify(stats)],
  ).catch((err) => logger.error('news scan stats failed', err, { source: 'news' }));
  return { ...stats, fresh };
}
