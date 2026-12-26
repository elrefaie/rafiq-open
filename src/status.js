// أمر /status: صورة سريعة عن صحة الخدمة والمزوّدين. الأرقام تقديرية لأنها من
// إعدادات الخدمة وحصة المزوّدين الخارجية، مش قياس مباشر لكل طلب.
import { config } from './config.js';
import { healthSnapshot } from './db.js';
import { activeProviders, chainFor } from './llm/index.js';
import { configuredProviders } from './video/index.js';

export async function buildStatus() {
  const providers = activeProviders();
  const snapshot = await healthSnapshot().catch(() => null);
  const counts = snapshot?.counts || {};

  const lines = [
    '📊 حالة رفيق',
    '',
    `المزوّدين المتظبطين: ${providers.length ? providers.join('، ') : 'مفيش'}`,
    `الكود: ${chainFor('code').join(' → ') || '—'}`,
    `المحادثة: ${chainFor('chat').join(' → ') || '—'}`,
    `الوسائط: ${chainFor('vision').join(' → ') || '—'}`,
    `الفيديو: ${configuredProviders().join('، ') || 'مفيش'}`,
    `البحث: ${config.search.tavilyKey ? 'Tavily' : 'مفيش'}`,
    '',
    `قاعدة البيانات: ${snapshot?.db_ok ? 'تمام' : 'مش متاحة'} (${snapshot?.latency_ms ?? '—'}ms)`,
    `مستخدمين: ${counts.users ?? '—'} · رسايل: ${counts.messages ?? '—'}`,
    `ملاحظات: ${counts.notes ?? '—'} · تذكيرات مستنية: ${counts.pending_reminders ?? '—'}`,
    `مشاريع مستقل متسجلة: ${counts.job_posts ?? '—'} · أخطاء ٢٤ ساعة: ${counts.errors_24h ?? '—'}`,
    '',
    'الأرقام دي تقديرية: حصص المزوّدين المجانية عندهم مش عندي، واللي بيتقاس هنا هو الاستهلاك عندنا.',
  ];
  return lines.join('\n');
}
