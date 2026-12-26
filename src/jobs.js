// مراقبة مشاريع مستقل: بنقرا RSS بتاعهم كل شوية، بنفلتر على كلمات تخص شغل
// المالك (APEX، Oracle، ERP، ZATCA، Next.js، React)، وبنبعت الجديد بس.
// الجديد بيتحدد بجدول job_posts: أي لينك اتشاف قبل كده مش هيتكرر.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

// كلمات الفلتر: عربي وإنجليزي، وكل واحدة بتتقارن على العنوان + الوصف بحروف صغيرة.
export const DEFAULT_KEYWORDS = [
  'apex',
  'oracle',
  'pl/sql',
  'plsql',
  'erp',
  'zatca',
  'فاتورة إلكترونية',
  'فاتوره الكترونيه',
  'next.js',
  'nextjs',
  'react',
  'رياكت',
];

function decodeEntities(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pick(block, tag) {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return match ? decodeEntities(match[1]) : '';
}

// قارئ RSS بسيط بالـregex: مفيش مكتبات في المشروع، والخلاصة شكلها ثابت.
export function parseRss(xml) {
  const items = [];
  const blocks = String(xml || '').match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    const link = pick(block, 'link');
    const title = pick(block, 'title');
    if (!link || !title) continue;
    items.push({
      link,
      title,
      summary: pick(block, 'description').slice(0, 400),
      publishedAt: pick(block, 'pubDate'),
    });
  }
  return items;
}

export function matchesKeywords(item, keywords = DEFAULT_KEYWORDS) {
  const haystack = `${item.title} ${item.summary}`.toLowerCase();
  return keywords.some((word) => haystack.includes(word.toLowerCase()));
}

export async function fetchFeed(url = config.jobs.rssUrl) {
  const res = await fetch(url, {
    headers: {
      // مستقل بيرفض الطلبات من غير User-Agent واضح، فده ثابت ومكتوب فيه اسم البوت.
      'user-agent': 'RafiqBot/1.0 (+https://example.com)',
      accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`مستقل RSS ${res.status}`);
  return parseRss(await res.text());
}

// بيرجّع المشاريع الجديدة بس (اللي لينكها مش موجود في job_posts).
export async function saveNewJobs(items) {
  const fresh = [];
  for (const item of items) {
    const { rows } = await query(
      `INSERT INTO job_posts (link, title, summary, published_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (link) DO NOTHING
       RETURNING id, link, title, summary`,
      [item.link, item.title, item.summary, item.publishedAt || null],
    );
    if (rows.length) fresh.push(rows[0]);
  }
  return fresh;
}

export function formatJob(job) {
  const lines = [`🔔 مشروع جديد على مستقل`, job.title, job.link];
  if (job.summary) lines.push(job.summary.slice(0, 200));
  return lines.join('\n');
}

export async function checkJobs({ url = config.jobs.rssUrl, keywords = config.jobs.keywords } = {}) {
  const items = await fetchFeed(url);
  const matching = items.filter((item) => matchesKeywords(item, keywords));
  const fresh = await saveNewJobs(matching);
  if (fresh.length) {
    logger.info('new job posts', { source: 'jobs.mostaql', count: fresh.length });
  }
  return { scanned: items.length, matching: matching.length, fresh };
}

// اللي اتلقط وماتبعتش لسه: بيتاخد من الداتا نفسها، عشان المشروع اللي نزل
// والخدمة نايمة (أو الوقت مش مناسب) ما يضيعش.
export async function unsentJobs({ withinHours = 24, limit = 3 } = {}) {
  const { rows } = await query(
    `SELECT id, link, title, summary FROM job_posts
      WHERE sent_at IS NULL AND found_at > now() - ($1::int * interval '1 hour')
      ORDER BY found_at ASC
      LIMIT $2`,
    [withinHours, limit],
  );
  return rows;
}

export async function markJobsSent(ids) {
  const list = (Array.isArray(ids) ? ids : []).filter((id) => id != null);
  if (!list.length) return 0;
  const { rowCount } = await query('UPDATE job_posts SET sent_at = now() WHERE id = ANY($1::bigint[])', [list]);
  return rowCount;
}

// مشروع فات عليه أكتر من يوم مش هيفيد حد، فبيتقفل بدل ما يفضل معلّق للأبد.
export async function expireOldJobs({ withinHours = 24 } = {}) {
  const { rowCount } = await query(
    "UPDATE job_posts SET sent_at = now() WHERE sent_at IS NULL AND found_at <= now() - ($1::int * interval '1 hour')",
    [withinHours],
  );
  return rowCount;
}
