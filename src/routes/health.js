import { config } from '../config.js';
import { healthSnapshot } from '../db.js';
import { sendJson } from '../http.js';
import { configuredProviders } from '../video/index.js';
import { activeProviders } from '../llm/index.js';
import { vectorAvailable } from '../memory.js';
import { readSession } from '../web/auth.js';

// الجذر: لو داخل بجلسة يروح على الواجهة، ولو زائر بيرجع رد صحة صغير (عشان
// فحص Render مايفشلش على redirect).
async function root(req, res) {
  const cookie = String(req.headers.cookie || '');
  const token = cookie.split(';').map((p) => p.trim()).find((p) => p.startsWith('rafiq_session='));
  const raw = token ? decodeURIComponent(token.split('=').slice(1).join('=')) : '';
  if (raw) {
    const session = await readSession(raw).catch(() => null);
    if (session) {
      res.writeHead(303, { location: '/web/chat' });
      res.end();
      return;
    }
  }
  sendJson(res, 200, { ok: true, service: 'rafiq' });
}

// الصحة العامة: أقل قدر ممكن من المعلومات. أي حد يقدر يتأكد إن الخدمة شغالة،
// ومش بيشوف مزوّدين ولا أرقام ولا إعدادات.
async function health(req, res) {
  try {
    const snapshot = await healthSnapshot();
    sendJson(res, 200, {
      ok: true,
      service: 'rafiq',
      uptime_seconds: Math.round(process.uptime()),
      db_ok: Boolean(snapshot.db_ok),
    });
  } catch (err) {
    sendJson(res, 503, { ok: false, error: String(err) });
  }
}

// التفاصيل للمالك بس، وبتتطلب توكن الإدارة. أي حد تاني بياخد 404.
async function details(req, res) {
  if (!config.adminToken || (req.headers.authorization || '') !== `Bearer ${config.adminToken}`) {
    return sendJson(res, 404, { ok: false });
  }
  try {
    const snapshot = await healthSnapshot();
    sendJson(res, 200, {
      ok: true,
      service: 'rafiq',
      model: config.llm.provider,
      // كل المزوّدين اللي مفتاحهم متظبط، عشان نعرف الراوتينج شايف مين.
      models: activeProviders(),
      // مزوّدو الفيديو اللي مفتاحهم متظبط. بيفضل فاضي لو مفيش ولا واحد.
      video: configuredProviders(),
      // محرّك البحث اللي مفتاحه متظبط، وبيبقى null لو مفيش.
      search: config.search.tavilyKey ? 'tavily' : null,
      timezone: config.timezone,
      // الذاكرة الدلالية شغالة لو جدول memory_chunks موجود.
      memory: (await vectorAvailable()) ? 'pgvector' : 'off',
      uptime_seconds: Math.round(process.uptime()),
      ...snapshot,
    });
  } catch (err) {
    sendJson(res, 503, { ok: false, error: String(err) });
  }
}

export const healthRoutes = [
  { method: 'GET', path: '/', handler: root },
  { method: 'GET', path: '/health', handler: health },
  { method: 'GET', path: '/health/details', handler: details },
];
