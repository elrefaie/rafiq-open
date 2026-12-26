// مصادر أفكار خارجية لحلقة التطوير: قنوات يوتيوب (RSS) وأخبار تقنية (RSS).
// القواعد: كل مادة معاها لينك مصدر وتاريخ، ومفيش فكرة بتتخزن من غير مصدر.
// المصادر المفعّلة بتتقري كل دورة، والباقي متسجل ومش بيتلمس لحد ما يتفعّل.
import { logger } from './logger.js';

export const SOURCES = [
  {
    key: 'yt-oracledevs',
    kind: 'youtube',
    name: 'Oracle Developers',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCdDhYMT2USoLdh4SZIsu_1g',
    enabled: true,
  },
  {
    key: 'yt-n8n',
    kind: 'youtube',
    name: 'n8n',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCiHVTkJtWSdc9N3h0nUGWLg',
    enabled: true,
  },
  {
    key: 'news-arstechnica',
    kind: 'rss',
    name: 'Ars Technica',
    url: 'https://feeds.arstechnica.com/arstechnica/technology-lab',
    enabled: true,
  },
  {
    key: 'news-techcrunch',
    kind: 'rss',
    name: 'TechCrunch',
    url: 'https://techcrunch.com/feed/',
    enabled: true,
  },
  // متسجلين ومتفعّلوش لسه — بيتفعّلوا بعد قياس أول ٣ أيام.
  {
    key: 'yt-oracleapex',
    kind: 'youtube',
    name: 'Oracle APEX',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCEpIXFjcQIztReQNLymvYrQ',
    enabled: false,
  },
  {
    key: 'yt-openai',
    kind: 'youtube',
    name: 'OpenAI',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCXZCJLdBC09xxGZ6gcdrc6A',
    enabled: false,
  },
  {
    key: 'yt-vercel',
    kind: 'youtube',
    name: 'Vercel',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCLq8gNoee7oXM7MvTdjyQvA',
    enabled: false,
  },
  {
    key: 'yt-fireship',
    kind: 'youtube',
    name: 'Fireship',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCsBjURrPoezykLs9EqgamOA',
    enabled: false,
  },
  {
    key: 'yt-leerob',
    kind: 'youtube',
    name: 'Lee Robinson',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCZMli3czZnd1uoc1ShTouQw',
    enabled: false,
  },
];

// فلتر رخيص قبل أي نداء موديل: كلام من عالم المالك وشغل رفيق.
// الفلتر مش حصري على مجاله: أي حاجة ليها تطبيق عملي أو بتجيب/توفر فلوس
// أو أداة جديدة تستاهل تتشاف. الموديل بعد كده هو اللي يقول تخصه ليه بالتحديد.
export const KEYWORDS = [
  // شغله المباشر
  'apex',
  'oracle',
  'pl/sql',
  'plsql',
  'erp',
  'zatca',
  'فاتورة إلكترونية',
  'next.js',
  'nextjs',
  'react',
  'node',
  // أتمتة ووكلاء وأدوات AI
  'agent',
  'agents',
  'automation',
  'automate',
  'أتمتة',
  'وكيل',
  'وكلاء',
  'workflow',
  'n8n',
  'zapier',
  'copilot',
  'cursor',
  'claude',
  'chatgpt',
  'gemini',
  'llm',
  'rag',
  'mcp',
  'prompt',
  'bot',
  'بوت',
  'telegram',
  'تيليجرام',
  'whatsapp',
  'واتساب',
  // مشاريع ودخل
  'freelance',
  'فريلانس',
  'مستقل',
  'client',
  'pricing',
  'revenue',
  'income',
  'saas',
  'startup',
  'side project',
  'دخل',
  'ربح',
  'تسعير',
  'عميل',
  'مشروع',
  'اشتراك',
  // عملي على ويندوز/الموبايل
  'windows',
  'android',
  'ios',
  'app',
  'extension',
  'plugin',
  'تطبيق',
  'إضافة',
  'ويندوز',
  'موبايل',
  // إنتاجية ومحتوى
  'productivity',
  'notion',
  'excel',
  'sheets',
  'calendar',
  'إنتاجية',
  'تنظيم',
  'creator',
  'content',
  'newsletter',
  'youtube',
  'محتوى',
  'كريتور',
];

const UA = 'RafiqBot/1.0 (+https://example.com)';

function decode(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (m, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pick(block, tag) {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return match ? decode(match[1]) : '';
}

// RSS فيه <item> وAtom فيه <entry>، والاتنين ليهم نفس الحقول المهمة.
export function parseFeed(xml) {
  const blocks = String(xml || '').match(/<(item|entry)[\s\S]*?<\/(item|entry)>/gi) || [];
  const items = [];
  for (const block of blocks) {
    const title = pick(block, 'title');
    let link = pick(block, 'link');
    if (!link) {
      const href = /<link[^>]*href="([^"]+)"/i.exec(block);
      link = href ? href[1] : '';
    }
    if (!link || !title) continue;
    const published =
      pick(block, 'pubDate') || pick(block, 'published') || pick(block, 'updated') || '';
    const summary =
      pick(block, 'description') || pick(block, 'summary') || pick(block, 'content') || '';
    items.push({
      link: link.trim(),
      title,
      summary: summary.slice(0, 400),
      publishedAt: published ? new Date(published).toISOString().slice(0, 10) : '',
    });
  }
  return items;
}

export function matchesKeywords(item, keywords = KEYWORDS) {
  const haystack = `${item.title || ''} ${item.summary || ''}`.toLowerCase();
  return keywords.some((word) => haystack.includes(String(word).toLowerCase()));
}

export async function fetchSource(source, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(source.url, {
    headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, */*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${source.name} ${res.status}`);
  return parseFeed(await res.text());
}

// بيقرا المصادر المفعّلة بس، بيرتّب الأحدث الأول، وبيرجّع اللي عدّى فلتر الكلمات.
export async function collectSources({
  now = new Date(),
  sources = SOURCES,
  maxPerSource = 8,
  keywords = KEYWORDS,
  fetchImpl = fetch,
} = {}) {
  const items = [];
  const errors = [];
  let scanned = 0;
  for (const source of sources.filter((s) => s.enabled)) {
    try {
      const found = await fetchSource(source, { fetchImpl });
      scanned += found.length;
      const recent = found
        .slice()
        .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
        .slice(0, maxPerSource);
      for (const item of recent) {
        if (!item.link || !item.publishedAt) continue;
        if (!matchesKeywords(item, keywords)) continue;
        items.push({
          source_key: source.key,
          source_name: source.name,
          link: item.link,
          title: item.title,
          summary: item.summary,
          published_at: item.publishedAt,
          captured_at: now.toISOString(),
        });
      }
    } catch (err) {
      errors.push({ source: source.key, error: String(err?.message || err).slice(0, 120) });
      logger.warn('idea source failed', { source: 'ideas.fetch', key: source.key, error: String(err?.message || err).slice(0, 120) });
    }
  }
  items.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
  return { scanned, matched: items.length, items, errors };
}
