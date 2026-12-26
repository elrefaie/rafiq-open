// أخبار اقتصادية مختصرة: بنقرا خلاصات RSS اقتصادية، ونمرّرها على فلتر صارم
// (بلاستيك وخاماته، الدولار وسعر الصرف، الطاقة) عشان مانغرقش المستخدم بأخبار عامة.
// كل خبر بيتسجل مرة واحدة في news_items، فالجديد بس اللي بيتبعت.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { parseRss } from './jobs.js';

export const DEFAULT_KEYWORDS = [
  // البلاستيك وخاماته
  'بلاستيك',
  'بوليمر',
  'بتروكيماويات',
  'نافتا',
  'راتنج',
  'خامات',
  'pp',
  'pe',
  'pvc',
  'pet',
  // الدولار والجنيه
  'دولار',
  'الجنيه',
  'سعر الصرف',
  'المركزي',
  // الطاقة
  'طاقة',
  'كهرباء',
  'بترول',
  'غاز',
  'وقود',
  'سولار',
];

// الذهب مستثنى: المالك بياخد قراءة ذهب لوحدها مرتين في اليوم، فمش عايزها هنا.
export const GOLD_WORDS = ['ذهب', 'الدهب', 'gold', 'عيار', 'الأونصة', 'الاوقية', 'الأوقية'];

export function isGoldNews(item) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  return GOLD_WORDS.some((word) => haystack.includes(word.toLowerCase()));
}

// المعيار الصارم: الخبر لازم يكون فيه تغيير مادي فعلي — رقم أو قرار —
// وميكونش كلام سوق يومي ولا حركة طفيفة.
const NUMBER = /[0-9٠-٩]/;
const DECISION_WORDS = [
  'قرار',
  'تعريفة',
  'رسم جمركي',
  'رسوم جمركية',
  'البنك المركزي',
  'تثبيت الفائدة',
  'رفع الفائدة',
  'خفض الفائدة',
  'قرار حكومي',
  'وزارة',
  'هيئة',
  'تعاقد',
  'توريد',
];
const SMALL_MOVE = ['طفيف', 'طفيفة', 'طفيفا', 'بشكل محدود', 'محدودة', 'استقرار'];

export function hasHardSignal(item) {
  const haystack = `${item.title} ${item.summary}`;
  if (NUMBER.test(haystack)) return true;
  return DECISION_WORDS.some((word) => haystack.includes(word));
}

// تحديثات سعر الصرف اليومية مش أخبار: بنرفضها إلا لو فيها قرار.
const DAILY_PRICE = /(سعر الدولار اليوم|آخر تحديث لسعر|تحديث لحظي|سعر الدولار .{0,20}اليوم|أسعار العملات اليوم)/;

// نشرات العملات اليومية: «سعر الدينار الكويتي اليوم»، «اليورو يتراجع بمنتصف
// التعاملات»، «اعرف سعر الدولار بكام في البنوك». دي بتغرق الفويس ومش أخبار،
// إلا لو فيها قرار أو رقم في سعر خام/منتج (زي سعر طن البولي إيثيلين).
const CURRENCY_QUOTE = /سعر\s+(الدولار|اليورو|الإسترليني|الاسترليني|الدينار|الريال|الدرهم|الين|اليوان|الروبل|الليرة)/;
const CURRENCY_VS_POUND = /(الدولار|اليورو|الإسترليني|الاسترليني|الدينار|الريال|الدرهم).{0,30}(مقابل الجنيه|أمام الجنيه|امام الجنيه|في البنوك|فى البنوك|بكام)/;
const SESSION_TALK = /(منتصف|ختام|يختتم|ختتم|نهاية|بداية)\s+تعاملات/;
const ROUND_THE_CLOCK = /على مدار الساعة/;

export function isCurrencyRoundup(item) {
  const title = String(item.title || '');
  if (DECISION_WORDS.some((word) => title.includes(word))) return false;
  // الذهب ليه قراءته اليومية عند المالك، فمش بيتشال هنا.
  if (GOLD_WORDS.some((word) => title.toLowerCase().includes(word.toLowerCase()))) return false;
  return CURRENCY_QUOTE.test(title)
    || CURRENCY_VS_POUND.test(title)
    || SESSION_TALK.test(title)
    || ROUND_THE_CLOCK.test(title);
}

export function isDailyPrice(item) {
  const title = String(item.title || '');
  if (DECISION_WORDS.some((word) => title.includes(word))) return false;
  return DAILY_PRICE.test(title) || isCurrencyRoundup(item);
}

export function isNoise(item) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  return SMALL_MOVE.some((word) => haystack.includes(word));
}

export function matchesNews(item, keywords = DEFAULT_KEYWORDS) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  // الفلتر صارم: لازم كلمة من القايمة، ومش بنقبل عنوان قصير أوي (غالبًا مش خبر).
  if (String(item.title || '').trim().length < 15) return false;
  if (isNoise(item)) return false;
  if (isDailyPrice(item)) return false;
  // لازم كلمة موضوعية + إشارة صلبة (رقم أو قرار)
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

// الأخبار اللي اتسجلت ولسه ما اتبعتتش (بتتبعت أول ما النافذة تفتح).
export async function unsentNews(limit = 5) {
  const { rows } = await query(
    'SELECT id, title, link, summary FROM news_items WHERE sent_at IS NULL ORDER BY id ASC LIMIT $1',
    [Math.min(limit, 20)],
  );
  return rows;
}

// الأخبار القديمة بتتشال: فويس النهاردة مش هيتكلم عن خبر من أسبوع.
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

// الأخبار اللي اتسجلت قبل ما الفلتر يتشد ماينفعش تتكلم في الفويس. بنشيلها وقت
// الإرسال كمان مش وقت التسجيل بس، عشان المخزون القديم ما يوصلش للصوت.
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

// الخبر لازم يتقال، واللينك يبقى مصدر في الآخر — مش لينك لوحده.
export function formatNewsDigest(items) {
  const lines = ['📰 أخبار تهمك', ''];
  for (const item of items.slice(0, 3)) {
    lines.push(`• ${item.title}`);
    const summary = String(item.summary || '').replace(/\s+/g, ' ').trim();
    if (summary) lines.push(summary.slice(0, 240));
    lines.push(`المصدر: ${item.link}`, '');
  }
  return lines.join('\n').trim();
}

// أهمية الخبر: قرار أو رقم في السعر بيهم أكتر من نشرة أسعار يومية.
// الرقم ده هو اللي بيرتّب الفويس، فالأهم بيتقال الأول.
const PRICE_TITLE = /(سعر (الدولار|اليورو|الجنيه|الدينار|الريال|الإسترليني|الدرهم)|منتصف التعاملات|ختام التعاملات|أسعار العملات)/;

export function newsImportance(item) {
  const haystack = `${item.title || ''} ${item.summary || ''}`;
  let score = 0;
  if (DECISION_WORDS.some((word) => haystack.includes(word))) score += 3;
  if (/%|٪/.test(haystack)) score += 2;
  if (NUMBER.test(haystack)) score += 1;
  if (PRICE_TITLE.test(String(item.title || ''))) score -= 3;
  return score;
}

// ترتيب ثابت: الأهم الأول، ولو التساوي فالأقدم الأول (مفيش خبر بيتنسى).
export function rankNews(items) {
  return items
    .map((item, index) => ({ item, index, score: newsImportance(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

// حدود الفويس: أقصر من دقيقة ونص، وأهم ٦ أخبار بالكتير في فويس واحد.
export const VOICE_ITEMS_MAX = 6;
export const VOICE_SECONDS_MAX = 85;

// قص على آخر كلمة كاملة: الكلمة المقطوعة في نصها بتطلع وحشة في السماع.
export function trimToWords(value, max) {
  const clean = String(value || '').trim();
  if (!max || clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const body = space > max * 0.6 ? cut.slice(0, space) : cut;
  return body.replace(/[\s،,؛;:.!؟\-–—]+$/u, '').trim();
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

// نص الفويس: أهم الأخبار الأول، جمل قصيرة بالعامية، من غير لينكات ولا إيموجي.
// الطول الحقيقي بيتقاس بعد التوليد في scheduler.js، والقص بيحصل بالقياس.
export function newsVoiceScript(items) {
  const ranked = rankNews(items).slice(0, VOICE_ITEMS_MAX);
  if (!ranked.length) return '';
  const lines = ['أخبار تهمك النهاردة.'];
  for (const item of ranked) {
    const title = spokenText(item.title);
    if (!title) continue;
    const firstSentence = String(item.summary || '')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!؟])\s/)[0];
    // العنوان الطويل بيكفي لوحده؛ التفصيل بيتقال بس لو فيه مكان.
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
  // بنسجّل نتيجة كل فحص عشان نفرّق بين «المصدر واقف» و«مفيش خبر عدّى الفلتر».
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

