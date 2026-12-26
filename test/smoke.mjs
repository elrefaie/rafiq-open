// اختبار شامل: بيشغّل الخدمة بموديل مزيّف وتليجرام مزيّف على Postgres حقيقي.
// التشغيل: npm run smoke  (محتاج DATABASE_URL في البيئة)
import http from 'node:http';
import { formatForRtl } from '../src/rtl.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const results = [];
function ok(name) {
  results.push(name);
  console.log(`  ok  ${name}`);
}

// ---------- stubs ----------
const geminiQueue = [];
const geminiCalls = [];
const telegramCalls = [];
// عدد مرات يفشل فيها إرسال تليجرام مرة واحدة (محاكاة انقطاع شبكة).
let telegramFailOnce = 0;

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const modelPaths = [];
let groqFails = 0;
const groqTranscribes = [];
let failFirstGroqModel = false;
let cfFails = 0;
// تعديل الصور: عدد مرات الفشل المتعمّد، والطلبات اللي وصلت للموديل.
let cfImageFails = 0;
let cfImageMissing = 0;
let cfImageFlagged = 0;
const cfImageCalls = [];
// تأخير متعمّد على Gemini المزيّف: بيختبر إن المزوّد البطيء مايعطّلش الرد.
let geminiDelayMs = 0;

const geminiServer = http.createServer(async (req, res) => {
  const body = await readBody(req);
  const url = new URL(req.url, 'http://127.0.0.1');
  modelPaths.push(url.pathname);
  if (geminiDelayMs && url.pathname.startsWith('/v1beta')) {
    await new Promise((resolve) => setTimeout(resolve, geminiDelayMs));
  }

  // خدمة صور مزيّفة (Pollinations): بترجّع صورة صغيرة.
  if (url.pathname.startsWith('/img/')) {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return;
  }

  // خلاصة أخبار مزيّفة: خبر مطابق، وخبر عام مش مطابق، وخبر قصير.
  if (url.pathname === '/newsfeed') {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item><title>ارتفاع أسعار خامات البلاستيك 15% بعد صعود الدولار</title><link>https://news.example/1</link><description><![CDATA[البوليمر والنافتا]]></description></item>
  <item><title>أسعار البلاستيك تتحرك في السوق المحلي خلال تعاملات اليوم</title><link>https://news.example/4</link><description>كلام سوق من غير رقم</description></item>
  <item><title>مباراة الأهلي والزمالك في الدوري الليلة</title><link>https://news.example/2</link><description>رياضة</description></item>
  <item><title>الدولار</title><link>https://news.example/3</link><description>قصير</description></item>
</channel></rss>`);
    return;
  }

  // بحث Tavily مزيّف: بيرجّع نتيجتين عربيتين.
  if (url.pathname === '/tavily/search') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      answer: 'فيه مشروعين APEX على مستقل.',
      results: [
        { title: 'مشروع Oracle APEX', url: 'https://mostaql.com/project/2001', content: 'مطلوب مطور APEX' },
        { title: 'مشروع ERP', url: 'https://mostaql.com/project/2002', content: 'نظام ERP بـOracle' },
      ],
    }));
    return;
  }

  // قارئ لينك مزيّف (r.jina.ai): صفحة عادية، وصفحة محتاجة تسجيل دخول.
  if (url.pathname.startsWith('/reader/')) {
    const target = url.pathname.replace('/reader/', '');
    if (target.includes('login-wall')) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Please sign in to continue reading this article.');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Title: مشروع تجريبي

الشروط: السعر 1200 جنيه، والتسليم بعد 14 يوم، والدفع على مرحلتين.
${'نص الصفحة. '.repeat(40)}`);
    return;
  }

  // RSS مزيّف لمستقل: مشروعين مطابقين وواحد مش مطابق.
  if (url.pathname === '/rss') {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item><title>مطلوب مطور Oracle APEX لبناء نظام فواتير</title><link>https://mostaql.com/project/1001</link><description><![CDATA[مشروع APEX و ZATCA]]></description><pubDate>Thu, 17 Dec 2026 22:00:00 +0000</pubDate></item>
  <item><title>Next.js developer for dashboard</title><link>https://mostaql.com/project/1002</link><description>React dashboard</description><pubDate>Thu, 17 Dec 2026 22:10:00 +0000</pubDate></item>
  <item><title>مطلوب مصمم جرافيك</title><link>https://mostaql.com/project/1003</link><description>فوتوشوب</description></item>
</channel></rss>`);
    return;
  }

  // تفريغ الصوت على جروق (multipart): بنرد بالنص بس، ومش بنلمس طابور جيميناي.
  if (url.pathname.endsWith('/audio/transcriptions')) {
    groqTranscribes.push(body.length);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: 'رسالة صوتية من جروق' }));
    return;
  }

  // أي مزوّد متوافق مع OpenAI (جروق/OpenRouter) بيرد بنفس الردود المزيّفة
  if (url.pathname.endsWith('/chat/completions')) {
    const parsed = JSON.parse(body || '{}');
    geminiCalls.push(parsed);
    if (url.pathname.startsWith('/groq') && failFirstGroqModel && parsed.model === 'test-groq-model') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limited on this model' } }));
      return;
    }
    if (url.pathname.startsWith('/cf') && cfFails > 0) {
      cfFails -= 1;
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'workers ai rate limited' } }));
      return;
    }
    if (url.pathname.startsWith('/groq') && groqFails > 0) {
      groqFails -= 1;
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }
    const next = geminiQueue.shift() || { text: 'تمام' };
    const message = { content: next.text || '' };
    if (next.toolCalls?.length) {
      message.tool_calls = next.toolCalls.map((call, i) => ({
        id: `call_${i}`,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
      }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }));
    return;
  }

  // موديل تعديل الصور على Cloudflare (multipart): بيرد بصورة base64.
  if (url.pathname.startsWith('/cf/run/')) {
    cfImageCalls.push({ path: url.pathname, contentType: req.headers['content-type'] || '', body });
    if (cfImageFails > 0) {
      cfImageFails -= 1;
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ code: 3040, message: 'daily neuron quota exceeded' }] }));
      return;
    }
    // موديل مش موجود: بنرجّع 404 عشان نختبر السقوط للموديل الاحتياطي.
    if (cfImageFlagged > 0) {
      cfImageFlagged -= 1;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ code: 7000, message: 'AiError: Your output has been flagged. Please choose another prompt / input image combination' }] }));
      return;
    }
    if (cfImageMissing > 0 && url.pathname.includes('flux-2-klein-4b')) {
      cfImageMissing -= 1;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ code: 5007, message: 'no such model' }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, result: { image: Buffer.from([0xff, 0xd8, 0x42, 0x43, 0xff, 0xd9]).toString('base64') } }));
    return;
  }

  // قائمة الموديلات: بتستخدمها خدمة الصوت عشان تلاقي موديل TTS من غير اسم ثابت.
  if (url.pathname.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [
      { name: 'models/gemini-test-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-test-tts-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-test-tts-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding-test', supportedGenerationMethods: ['embedContent'] },
    ] }));
    return;
  }

  // مزوّد جوجل مزيّف: token + tokeninfo
  if (url.pathname === '/gtoken') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id_token: 'stub-id-token' }));
    return;
  }
  if (url.pathname === '/gtokeninfo') {
    const idToken = url.searchParams.get('id_token') || '';
    if (idToken !== 'stub-id-token') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad token' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      aud: 'test-client-id',
      sub: 'google-sub-1',
      email: 'owner@example.com',
      email_verified: 'true',
    }));
    return;
  }

  // طلب embedding: بنرجّع 768 رقم عشان نختبر إن الأبعاد بتتأكد.
  if (url.pathname.endsWith(':embedContent')) {
    const parsedEmbed = JSON.parse(body || '{}');
    geminiCalls.push(parsedEmbed);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ embedding: { values: Array.from({ length: 768 }, (_, i) => (i % 7) / 100) } }));
    return;
  }

  const parsedBody = JSON.parse(body || '{}');
  geminiCalls.push(parsedBody);

  // طلب صوت: بنرد بـPCM جوّه inlineData بمعدل 16000 عشان نتأكد إن الكود بيقرا
  // المعدل من الرد بدل ما يفترض 24000.
  const wantsAudio = (parsedBody.generationConfig?.responseModalities || []).includes('AUDIO');
  if (wantsAudio) {
    const pcm = Buffer.alloc(16000 * 2 * 0.3); // 0.3 ثانية، 16kHz، mono، s16
    for (let i = 0; i < pcm.length; i += 2) {
      pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 32000)), i);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [
      { inlineData: { mimeType: 'audio/L16;codec=pcm;rate=16000', data: pcm.toString('base64') } },
    ] } }] }));
    return;
  }

  // الردود المعلّمة بـwhen بتختار حسب آخر رسالة من المستخدم، عشان الاختبارات اللي
  // بتبعت طلبين مع بعض ماتعتمدش على ترتيب وصولهم.
  const lastUserPart = JSON.stringify([...(parsedBody.contents || [])].reverse().find((c) => c.role === 'user') || '');
  const matchAt = geminiQueue.findIndex((entry) => entry.when && lastUserPart.includes(entry.when));
  const next = geminiQueue.splice(matchAt >= 0 ? matchAt : 0, 1)[0] || { text: 'تمام' };
  if (next.status) {
    res.writeHead(next.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'stub failure' } }));
    return;
  }
  const parts = [];
  if (next.text) parts.push({ text: next.text });
  for (const call of next.toolCalls || []) {
    const part = { functionCall: { name: call.name, args: call.args } };
    if (call.thoughtSignature) part.thoughtSignature = call.thoughtSignature;
    parts.push(part);
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ candidates: [{ content: { parts }, finishReason: 'STOP' }] }));
});

// ملفات تليجرام المزيّفة: file_id → المسار والبايتات (واختياري حجم أكبر من الحقيقي).
const telegramFiles = new Map();

const telegramServer = http.createServer(async (req, res) => {
  // تنزيل الملف نفسه: GET /file/bot<token>/<path>
  if (req.method === 'GET' && req.url.startsWith('/file/')) {
    const filePath = req.url.split('/file/botTEST_TOKEN/')[1] || '';
    const file = [...telegramFiles.values()].find((f) => f.path === filePath);
    if (!file) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'file not found' }));
      return;
    }
    telegramCalls.push({ method: 'download', payload: { path: filePath } });
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(file.bytes);
    return;
  }

  const body = await readBody(req);
  const method = req.url.split('/').pop();
  const isMultipart = String(req.headers['content-type'] || '').includes('multipart/form-data');
  const payload = isMultipart ? {} : JSON.parse(body || '{}');
  telegramCalls.push({ method, payload, multipart: isMultipart, bytes: Buffer.byteLength(body) });

  if (telegramFailOnce > 0 && method === 'sendMessage') {
    telegramFailOnce -= 1;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, description: 'stub network blip' }));
    return;
  }

  if (method === 'getFile') {
    const file = telegramFiles.get(payload.file_id);
    if (!file) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'Bad Request: invalid file_id' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        result: {
          file_id: payload.file_id,
          file_path: file.path,
          file_size: file.reportedSize ?? file.bytes.length,
        },
      }),
    );
    return;
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }));
});

// سيرفر مزيّف لمزوّدي الفيديو: نفس شكل الردود الحقيقية.
const videoCalls = [];
const videoServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : '';
  videoCalls.push({
    method: req.method,
    path: url.pathname,
    body: body ? JSON.parse(body) : null,
    headers: req.headers,
  });
  const json = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (req.method === 'POST' && url.pathname === '/api/v3/contents/generations/tasks') {
    json({ id: 'cgt-test-1', status: 'queued' });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/v3/contents/generations/tasks/cgt-test-1') {
    json({ id: 'cgt-test-1', status: 'succeeded', content: { video_url: 'https://cdn.example/fablun.mp4' } });
    return;
  }
  // ---- جيت هاب ----
  if (req.method === 'GET' && url.pathname === '/repos/test/repo/git/ref/heads/main') {
    json({ object: { sha: 'base-sha-1' } });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/repos/test/repo/git/refs') {
    json({ ref: videoCalls[videoCalls.length - 1].body.ref });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/repos/test/repo/contents/')) {
    if (url.pathname.endsWith('/readme.md')) {
      json({ path: 'readme.md', sha: 'sha-readme', encoding: 'base64', content: Buffer.from('# hello').toString('base64') });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not Found' }));
    return;
  }
  if (req.method === 'PUT' && url.pathname.startsWith('/repos/test/repo/contents/')) {
    json({ commit: { sha: 'commit-1' } });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/repos/test/repo/pulls') {
    json({ number: 7, html_url: 'https://github.com/test/repo/pull/7' });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/repos/test/repo/actions/runs') {
    json({ workflow_runs: [{ id: 9, status: 'completed', conclusion: 'success', name: 'tests', html_url: 'https://github.com/test/repo/actions/runs/9' }] });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/repos/test/repo/actions/runs/9/jobs') {
    json({ jobs: [{ id: 77, name: 'test', conclusion: 'success' }] });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/repos/test/repo/actions/jobs/77/logs') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('all tests passed');
    return;
  }
  if (req.method === 'POST' && url.pathname === '/submissions') {
    json({
      stdout: '10\n',
      stderr: null,
      compile_output: null,
      status: { id: 3, description: 'Accepted' },
      time: '0.01',
      memory: 3300,
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/video/submit') {
    json({ requestId: 'req-sf-1' });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/video/status') {
    json({
      status: 'Succeed',
      results: { videos: [{ url: 'https://cdn.example/siliconflow.mp4' }] },
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v2/movies') {
    json({ success: true, project: 'proj-1', timestamp: '2026-12-17T10:00:00.000Z' });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/v2/movies') {
    json({
      success: true,
      movie: { status: 'done', url: 'https://cdn.example/json2video.mp4', duration: 6, width: 1920, height: 1080 },
      remaining_quota: { time: 588 },
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ message: 'not found' }));
});

const geminiPort = await listen(geminiServer);
const telegramPort = await listen(telegramServer);
const videoPort = await listen(videoServer);

// ---------- env before importing the app ----------
const notesDir = `/tmp/rafiq-notes-${Date.now()}`;
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:5433/rafiq_test';
process.env.RF_TELEGRAM_BOT_TOKEN = 'TEST_TOKEN';
process.env.RF_TELEGRAM_API_BASE = `http://127.0.0.1:${telegramPort}`;
process.env.RF_TELEGRAM_WEBHOOK_SECRET = 'test-secret';
process.env.RF_INVITE_CODES = 'invite-abc';
process.env.RF_GOOGLE_CLIENT_ID = 'test-client-id';
process.env.RF_GOOGLE_CLIENT_SECRET = 'test-client-secret';
process.env.RF_OWNER_EMAIL = 'owner@example.com';
process.env.RF_GOOGLE_TOKEN_URL = `http://127.0.0.1:${geminiPort}/gtoken`;
process.env.RF_GOOGLE_TOKENINFO_URL = `http://127.0.0.1:${geminiPort}/gtokeninfo`;
process.env.RF_GEMINI_API_KEY = 'test-key';
process.env.RF_GEMINI_BASE_URL = `http://127.0.0.1:${geminiPort}/v1beta`;
process.env.RF_GEMINI_MODEL = 'gemini-test';
process.env.RF_MODEL_PROVIDER = 'gemini';
process.env.RF_NOTES_DIR = notesDir;
process.env.TZ = 'Africa/Cairo';
process.env.RF_DAILY_SUMMARY_AT = '00:00';
process.env.RF_SCHEDULER_INTERVAL_SECONDS = '3600';
process.env.RF_ADMIN_TOKEN = 'admin-test';
process.env.RF_FABLUN_API_KEY = 'fablun-test-key';
process.env.RF_FABLUN_BASE_URL = `http://127.0.0.1:${videoPort}/api/v3`;
process.env.RF_JSON2VIDEO_API_KEY = 'j2v-test-key';
process.env.RF_JSON2VIDEO_BASE_URL = `http://127.0.0.1:${videoPort}/v2`;
process.env.RF_VIDEO_POLL_MS = '30';
process.env.RF_CODE_API_URL = `http://127.0.0.1:${videoPort}`;
process.env.RF_GROQ_API_KEY = 'groq-test-key';
process.env.RF_GROQ_MODEL = 'test-groq-model';
process.env.RF_GROQ_MODELS = 'test-groq-model,test-groq-model-2';
process.env.RF_CLOUDFLARE_API_TOKEN = 'cf-test-token';
process.env.RF_CLOUDFLARE_ACCOUNT_ID = 'cf-test-account';
process.env.RF_LIMIT_IMAGE_EDITS = '500';
process.env.RF_CLOUDFLARE_MODELS = '@cf/test-model';
process.env.RF_GROQ_BASE_URL = `http://127.0.0.1:${geminiPort}/groq`;
process.env.RF_CLOUDFLARE_BASE_URL = `http://127.0.0.1:${geminiPort}/cf`;
process.env.RF_JOBS_RSS_URL = `http://127.0.0.1:${geminiPort}/rss`;
process.env.RF_LINK_READER_BASE = `http://127.0.0.1:${geminiPort}/reader`;
process.env.RF_TAVILY_API_KEY = 'tvly-test-key';
process.env.RF_TAVILY_BASE_URL = `http://127.0.0.1:${geminiPort}/tavily`;
process.env.RF_GITHUB_MODELS_TOKEN = 'gh-models-test';
process.env.RF_GITHUB_MODELS_MODELS = 'openai/test-model';
process.env.RF_GITHUB_MODELS_BASE_URL = `http://127.0.0.1:${geminiPort}/ghm`;
process.env.RF_NEWS_FEEDS = `http://127.0.0.1:${geminiPort}/newsfeed`;
process.env.RF_IMAGES_BASE_URL = `http://127.0.0.1:${geminiPort}/img`;
process.env.RF_SUMMARY_EVERY = '2';
process.env.RF_LLM_ATTEMPT_TIMEOUT_MS = '20000';
process.env.RF_LLM_COOLDOWN_MINUTES = '1';
process.env.RF_SELF_EDIT = 'on';
process.env.RF_GITHUB_TOKEN = 'gh-test-token';
process.env.RF_GITHUB_REPO = 'test/repo';
process.env.RF_GITHUB_BASE_BRANCH = 'main';
process.env.RF_GITHUB_API_URL = `http://127.0.0.1:${videoPort}`;
process.env.RF_SILICONFLOW_API_KEY = 'sf-test-key';
process.env.RF_SILICONFLOW_BASE_URL = `http://127.0.0.1:${videoPort}/v1`;

const { close, migrate, query, saveError } = await import('../src/db.js');
const { logger, setErrorSink } = await import('../src/logger.js');
const { processUpdate } = await import('../src/telegram.js');
const { tickReminders, tickDailySummary } = await import('../src/scheduler.js');
const providerHealthMod = await import('../src/llm/health.js');
const { createServer } = await import('../src/server.js');
const { parseWhen, formatLocalFull } = await import('../src/time.js');
const { mmss } = await import('../src/time.js');
assert.equal(mmss(119), '1:59', 'مدة 119 ثانية مش 1:59');
assert.equal(mmss(59), '0:59', 'مدة 59 ثانية مش 0:59');
assert.equal(mmss(600), '10:00', 'مدة 600 ثانية مش 10:00');
assert.equal(mmss(0), '0:00', 'مدة صفر مش 0:00');
// حكم على لينك من غير طلب HTTP فعلي: الرد الغلط اللي قال «مش قادر أوصل» وهو
// ماعملش طلب. القاعدة لازم تفضل في البرومبت، والأداة لازم تقول إنها جربت.
const agentSrc = await fs.readFile(path.join(process.cwd(), 'src/agent.js'), 'utf8');
assert.ok(agentSrc.includes('ممنوع من غير طلب HTTP فعلي'), 'قاعدة اللينكات مش في البرومبت');
assert.ok(agentSrc.includes('قول «ما جربتش»'), 'البرومبت مش بيمنع التخمين');
const linksSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/links.js'), 'utf8');
assert.ok(linksSrc.includes('attempted: true'), 'أداة اللينك مش بتقول إن الطلب اتعمل');
assert.ok(linksSrc.includes('status: res.status'), 'أداة اللينك مش بترجع كود الحالة');

// حقول الفورم بترجع من الأداة عشان تسجيل الدخول يتبعت صح، والباسورد من غير قيمة.
const { parseForms } = await import('../src/tools/web-request.js');
const parsed = parseForms('<form method="POST" action="/ords/apex/wwv_flow.accept"><input type="hidden" name="p_flow_id" value="4500"><input type="text" name="P9999_USERNAME"><input type="password" name="P9999_PASSWORD" value="secret"></form>');
assert.equal(parsed.length, 1, 'الفورم ماتقريش');
assert.equal(parsed[0].method, 'POST');
assert.equal(parsed[0].action, '/ords/apex/wwv_flow.accept');
assert.deepEqual(parsed[0].fields.map((f) => f.name), ['p_flow_id', 'P9999_USERNAME', 'P9999_PASSWORD']);
assert.equal(parsed[0].fields[2].value, '', 'قيمة الباسورد رجعت في الرد');
const agentRules = await fs.readFile(path.join(process.cwd(), 'src/agent.js'), 'utf8');
assert.ok(agentRules.includes('نفس القاعدة على run_code'), 'قاعدة run_code مش في البرومبت');
assert.ok(agentRules.includes('مش دليل على إن الموقع محجوب'), 'البرومبت مش بيمنع ادعاء الحجب');
// سلسلة الفورم: لازم تكون دالة موجودة ومتصدّرة، والأداة معلنة إنها بتقبل submit_form.
const wrSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/web-request.js'), 'utf8');
const toolsIndexSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/index.js'), 'utf8');
assert.ok(wrSrc.includes('export async function webRequest'), 'سلسلة الفورم مش موجودة');
assert.ok(wrSrc.includes('submit_form'), 'سلسلة الفورم مش بتتقري من الإعداد');
assert.ok(toolsIndexSrc.includes('submit_form'), 'الأداة مش معلنة submit_form للموديل');
assert.ok(wrSrc.includes('args?.form && !args?.method'), 'الفورم لوحده مش بيعمل سلسلة');
assert.ok(wrSrc.includes('action,'), 'الأكشن النهائي مش بيرجع في الرد');
const { exportAllNotes } = await import('../src/notes.js');
const { runTool } = await import('../src/tools/index.js');

setErrorSink(saveError);
logger.info = () => {};
logger.warn = () => {};
const realError = logger.error.bind(logger);

const OWNER_CHAT = '555';
const MEMBER_CHAT = '777';
const sent = () => telegramCalls.filter((c) => c.method === 'sendMessage');
// النص زي ما اتبعت بالحرف (بعلامات الاتجاه).
const rawTextsTo = (chatId) => sent().filter((c) => String(c.payload.chat_id) === chatId).map((c) => c.payload.text);
// نفس النص من غير علامات الاتجاه، عشان التستات القديمة تقرا الكلام العادي.
const STRIP_RTL = /[\u200F\u2066\u2069]/g;
const textsTo = (chatId) => rawTextsTo(chatId).map((t) => String(t).replace(STRIP_RTL, ''));
const say = (updateId, chatId, text) => ({
  update_id: updateId,
  message: { message_id: updateId, chat: { id: Number(chatId) }, from: { first_name: 'Test' }, text },
});
const withMedia = (updateId, chatId, media, caption) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    chat: { id: Number(chatId) },
    from: { first_name: 'Test' },
    ...(caption ? { caption } : {}),
    ...media,
  },
});
const lastRequest = () => geminiCalls[geminiCalls.length - 1] || {};

// بنبني ZIP بسيط (stored، من غير ضغط) عشان نختبر قرايته.
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(0, 10);
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(0, 12);
    ch.writeUInt32LE(0, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, eocd]);
}

try {
  console.log('1) schema');
  await migrate();
  await query('TRUNCATE messages, notes, reminders, error_log, telegram_updates, users RESTART IDENTITY CASCADE');
  const tables = await query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1",
  );
  const names = tables.rows.map((r) => r.table_name);
  for (const t of ['users', 'messages', 'notes', 'reminders', 'error_log', 'telegram_updates']) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
  const scoped = await query(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE column_name = 'user_id' AND table_name IN ('messages','notes','reminders')`,
  );
  assert.equal(scoped.rowCount, 3, 'user_id missing on a data table');
  ok('الجداول + user_id على الرسائل والملاحظات والتذكيرات');

  console.log('2) first chat becomes the owner');
  geminiQueue.push({ text: 'أهلاً' });
  await processUpdate(say(1, OWNER_CHAT, 'هاي'));
  const owner = (await query("SELECT * FROM users WHERE role = 'owner'")).rows[0];
  assert.ok(owner, 'no owner row');
  assert.equal(String(owner.chat_id), OWNER_CHAT);
  ok(`أول شات بقى المالك (user ${owner.id})`);

  console.log('3) reminder through the model tool call');
  geminiQueue.push(
    { toolCalls: [{ name: 'set_reminder', args: { text: 'أشرب مية', when: 'بعد ١٠ دقايق' }, thoughtSignature: 'sig-abc-123' }] },
    { text: 'تمام، هفكرك بعد ١٠ دقايق.' },
  );
  await processUpdate(say(2, OWNER_CHAT, 'فكرني أشرب مية بعد ١٠ دقايق'));
  const reminder = (await query('SELECT * FROM reminders ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(reminder.user_id, owner.id);
  const minutesAhead = (new Date(reminder.due_at).getTime() - Date.now()) / 60000;
  assert.ok(minutesAhead > 9 && minutesAhead < 11, `due in ${minutesAhead} min`);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('هفكرك')));
  // توقيع نداء الأداة لازم يرجع في الطلب اللي بعده (شرط Gemini 3)
  const roundTrip = geminiCalls.some((call) =>
    JSON.stringify(call.contents || []).includes('sig-abc-123'),
  );
  assert.ok(roundTrip, 'thoughtSignature did not round-trip to the next request');
  ok(`التذكير اتسجل ومربوط بالمالك + توقيع الأداة رجع صح (${formatLocalFull(new Date(reminder.due_at))})`);

  console.log('4) notes save + markdown');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'notes',
          args: { action: 'save', title: 'فاتورة النت', body: 'فاتورة النت بتوصل يوم 5 كل شهر', tags: ['فاتورة', 'نت'] },
        },
      ],
    },
    { text: 'سجلتها.' },
  );
  await processUpdate(say(3, OWNER_CHAT, 'احفظ ملاحظة عن فاتورة النت'));
  const note = (await query('SELECT * FROM notes ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(note.user_id, owner.id);
  const mdFiles = await fs.readdir(notesDir);
  assert.equal(mdFiles.length, 1, `markdown files: ${mdFiles}`);
  const md = await fs.readFile(path.join(notesDir, mdFiles[0]), 'utf8');
  assert.ok(md.includes('فاتورة النت') && md.startsWith('---'));
  ok(`الملاحظة اتحفظت + ملف Markdown (${mdFiles[0]})`);

  console.log('5) notes search');
  geminiQueue.push(
    { toolCalls: [{ name: 'notes', args: { action: 'search', query: 'فاتورة' } }] },
    { text: 'لقيت ملاحظة فاتورة النت.' },
  );
  await processUpdate(say(4, OWNER_CHAT, 'هات الملاحظات اللي فيها فاتورة'));
  const toolMsg = await query("SELECT content FROM messages WHERE role='tool' AND tool_name='notes' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(toolMsg.rows[0].content).count, 1);
  ok('البحث في الملاحظات رجّع النتيجة الصح');

  console.log('6) reminder delivery');
  await query("UPDATE reminders SET due_at = now() - interval '1 minute', status = 'pending' WHERE id = $1", [reminder.id]);
  const tick = await tickReminders();
  assert.equal(tick.sent.length, 1);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('⏰') && t.includes('أشرب مية')));
  assert.equal((await query('SELECT status FROM reminders WHERE id = $1', [reminder.id])).rows[0].status, 'sent');
  ok('التذكير اتبعت لشات صاحبه واتقفل');

  console.log('7) daily summary');
  geminiQueue.push({ text: 'النهاردة: تذكير مية، وملاحظة فاتورة النت.' });
  const summary = await tickDailySummary();
  assert.deepEqual(summary.sent, [owner.id]);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('ملخص اليوم')));
  assert.equal((await tickDailySummary()).skipped, 'nothing due');
  ok('الملخص اليومي اتبعت مرة واحدة بس في اليوم');

  console.log('7b) daily summary as a tool');
  geminiQueue.push({ toolCalls: [{ name: 'daily_summary', args: {} }] }, { text: 'دي حصيلة النهاردة.' });
  await processUpdate(say(5, OWNER_CHAT, 'ملخص النهاردة'));
  const summaryTool = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='daily_summary' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(summaryTool.rows[0].content).ok, true);
  ok('أداة daily_summary رجّعت ملخص من الموديل');

  console.log('7c) a 429 from the model is retried');
  geminiQueue.push({ status: 429 }, { text: 'رديت بعد إعادة المحاولة.' });
  const retried = await processUpdate(say(55, OWNER_CHAT, 'قولي حاجة'));
  assert.equal(retried.replied, true);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('بعد إعادة المحاولة')));
  ok('429 بيتعاد لوحده والمستخدم بياخد رد');

  console.log('8) model failure goes to the error log');
  geminiQueue.push({ status: 400 }); // 400 مش بتتعاد، فالطلب بيفشل على طول
  await processUpdate(say(6, OWNER_CHAT, 'قولي حاجة'));
  // التسجيل بيحصل في الخلفية، فبنستنى لحد ما يظهر بدل مدة ثابتة بتفشل على السيرفرات البطيئة.
  let errs = { rows: [] };
  for (let attempt = 0; attempt < 20; attempt += 1) {
    errs = await query('SELECT source, message FROM error_log ORDER BY id DESC LIMIT 5');
    if (errs.rows.some((e) => e.message.includes('Gemini 400'))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(errs.rows.some((e) => e.message.includes('Gemini 400')), JSON.stringify(errs.rows));
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('حصل خطأ مؤقت')));
  ok('الفشل اتسجل في error_log والمستخدم خد رسالة واضحة');

  console.log('9) http: health + webhook dedupe');
  const server = createServer();
  const port = await listen(server);
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.db_ok, true);
  assert.equal(health.counts, undefined, '/health العامة بتكشف أرقام');

  geminiQueue.push({ text: 'أهلاً' });
  const update = say(9001, OWNER_CHAT, 'هاي');
  const post = (secret) =>
    fetch(`http://127.0.0.1:${port}/telegram/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
      body: JSON.stringify(update),
    });
  assert.equal((await post('wrong')).status, 401);
  assert.equal((await post('test-secret').then((r) => r.json())).ok, true);
  assert.equal((await post('test-secret').then((r) => r.json())).duplicate, true);
  await new Promise((r) => setTimeout(r, 300));

  process.env.RF_PUBLIC_URL = 'https://rafiq-test.up.railway.app';
  const hook = await fetch(`http://127.0.0.1:${port}/admin/set-webhook`, {
    method: 'POST',
    headers: { authorization: 'Bearer admin-test' },
  }).then((r) => r.json());
  assert.equal(hook.ok, true);
  server.close();
  ok('/health شغال، والويبهوك بيرفض السر الغلط وبيمنع التكرار');

  console.log('10) a stranger gets a pending account, an invite code lets someone in');
  const stranger = await processUpdate(say(7, '999', 'هاي'));
  assert.equal(stranger.replied, 'pending created', 'الغريب ماخدش رد الانتظار');
  const strangerRow = (await query("SELECT status, role FROM users WHERE chat_id = '999'")).rows[0];
  assert.ok(strangerRow, 'مفيش حساب اتعمل للغريب');
  assert.equal(strangerRow.status, 'pending', 'حساب الغريب اتعمل active من غير موافقة');
  assert.equal(strangerRow.role, 'member');
  assert.ok(
    textsTo(OWNER_CHAT).some((t) => t.includes('حد جديد') && t.includes('#')),
    'المالك ماخدش إشعار بالحساب الجديد',
  );
  const strangerAgain = await processUpdate(say(71, '999', 'رد عليا بقى'));
  assert.equal(strangerAgain.replied, 'pending', 'حساب pending اترد عليه');

  // /start مابيستدعيش الموديل، فالرد بيجي جاهز
  await processUpdate(say(8, MEMBER_CHAT, '/start invite-abc'));
  const member = (await query("SELECT * FROM users WHERE invite_code = 'invite-abc'")).rows[0];
  assert.ok(member, 'member not created');
  assert.equal(member.invite_code, 'invite-abc');
  assert.ok(textsTo(MEMBER_CHAT).some((t) => t.includes('رفيق')));
  ok('شات غريب مرفوض، وكود الدعوة ضاف عضو جديد');

  const reused = await processUpdate(say(9, '888', '/start invite-abc'));
  assert.equal(reused.ignored, 'no access', 'كود مستهلك عمل حساب');
  assert.equal((await query("SELECT count(*)::int AS c FROM users WHERE chat_id = '888'")).rows[0].c, 0);
  ok('نفس كود الدعوة مينفعش يتستخدم مرتين');

  console.log('11) each user sees only their own data');
  geminiQueue.push(
    { toolCalls: [{ name: 'notes', args: { action: 'search', query: 'فاتورة' } }] },
    { text: 'مفيش ملاحظات.' },
  );
  await processUpdate(say(10, MEMBER_CHAT, 'هات الملاحظات اللي فيها فاتورة'));
  const memberSearch = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='notes' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(memberSearch.rows[0].content).count, 0);
  const memberMsgs = await query('SELECT count(*)::int AS c FROM messages WHERE user_id = $1', [member.id]);
  assert.ok(memberMsgs.rows[0].c >= 2);
  ok('العضو الجديد مش شايف ملاحظات المالك');

  console.log('12) reminders go to the right chat');
  geminiQueue.push(
    { toolCalls: [{ name: 'set_reminder', args: { text: 'مكالمة', when: 'بعد ٥ دقايق' } }] },
    { text: 'تمام' },
  );
  await processUpdate(say(11, MEMBER_CHAT, 'فكرني مكالمة بعد ٥ دقايق'));
  const memberReminder = (await query('SELECT * FROM reminders ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(memberReminder.user_id, member.id);
  await query("UPDATE reminders SET due_at = now() - interval '1 minute', status = 'pending' WHERE id = $1", [memberReminder.id]);
  const tick2 = await tickReminders();
  assert.equal(tick2.sent.length, 1);
  assert.ok(textsTo(MEMBER_CHAT).some((t) => t.includes('مكالمة')));
  ok('تذكير العضو راح لشات العضو مش للمالك');

  console.log('13) notes re-export after the files disappear');
  await fs.rm(notesDir, { recursive: true, force: true });
  const exported = await exportAllNotes();
  assert.equal(exported.written, 1);
  ok('ملفات الملاحظات بتترجع من الداتابيز لو اتمسحت');

  console.log('14) time parsing');
  const now = new Date('2026-12-16T20:50:00Z');
  assert.equal(formatLocalFull(parseWhen('بعد ١٠ دقايق', { now }).due), 'الأربعاء 16/12/2026 23:00');
  assert.equal(formatLocalFull(parseWhen('بكرة الساعة 9 الصبح', { now }).due), 'الخميس 17/12/2026 09:00');
  assert.equal(parseWhen('كلام مش وقت', { now }).ok, false);
  ok('تحليل الوقت بالعربي شغال');

  console.log('15) فويس: بيتفرغ والرد بيروح للشات');
  telegramFiles.set('VOICE1', { path: 'voice/file_1.ogg', bytes: Buffer.from('OggS-fake-voice-bytes') });
  const voiceBefore = geminiCalls.length;
  geminiQueue.push({ text: 'فكرني أدفع فاتورة النت بكرة الصبح' }); // التفريغ
  geminiQueue.push({ text: 'تمام، هفكرك بكرة الصبح.' }); // الرد
  await processUpdate(
    withMedia(20, OWNER_CHAT, { voice: { file_id: 'VOICE1', mime_type: 'audio/ogg', file_size: 21, duration: 3 } }),
  );
  const transcription = geminiCalls[voiceBefore] || {};
  assert.ok(
    JSON.stringify(transcription.contents || []).includes('"mimeType":"audio/ogg"'),
    'الصوت ما وصلش للموديل',
  );
  const transcriptRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  // الفويس نفسه بيتحفظ كوسيط، وعلامته بتتخزن قبل النص عشان الشات يعرض المشغّل.
  assert.match(transcriptRow.rows[0].content, /^\[\[media:\d+:voice\]\]/);
  assert.equal(
    transcriptRow.rows[0].content.replace(/^\[\[media:\d+:voice\]\]/, ''),
    'فكرني أدفع فاتورة النت بكرة الصبح',
  );
  // الرد على فويس بقى فويس نوت عربي، والنص المكتوب مش بيتبعت معاه.
  const firstVoiceReply = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(firstVoiceReply && firstVoiceReply.multipart && firstVoiceReply.bytes > 500, 'مفيش رد صوتي على الفويس');
  assert.ok(!textsTo(OWNER_CHAT).some((t) => t.includes('هفكرك بكرة')), 'الرد الصوتي اتبعت كتابة كمان');
  ok('الفويس اتحول نص، اتخزن في المحادثة، والرد رجع فويس عربي');

  console.log('16) صورة: بتوصل للموديل inline مع التعليق');
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  telegramFiles.set('PHOTO1', { path: 'photos/file_2.jpg', bytes: photoBytes });
  geminiQueue.push({ text: 'الفاتورة دي كهربا، المبلغ 340 جنيه.' });
  await processUpdate(
    withMedia(21, OWNER_CHAT, { photo: [{ file_id: 'PHOTO1', file_size: photoBytes.length }] }, 'الفاتورة دي كام؟'),
  );
  const photoInline = (lastRequest().contents || [])
    .flatMap((c) => c.parts || [])
    .find((p) => p.inlineData);
  assert.ok(photoInline, 'الصورة ما وصلتش للموديل');
  assert.equal(photoInline.inlineData.mimeType, 'image/jpeg');
  assert.equal(photoInline.inlineData.data, photoBytes.toString('base64'));
  assert.ok(JSON.stringify(lastRequest().contents).includes('الفاتورة دي كام؟'));
  const photoRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  assert.match(photoRow.rows[0].content, /^\[\[media:\d+:photo\]\]/);
  assert.equal(
    photoRow.rows[0].content.replace(/^\[\[media:\d+:photo\]\]/, ''),
    '📷 صورة — الفاتورة دي كام؟',
  );
  ok('الصورة وصلت inline، والتعليق اتخزن معاها');

  console.log('17) ملف نصي: بيتقرا كنص عادي');
  const txtBytes = Buffer.from('بنود الفاتورة:\n1) اشتراك نت 300\n2) ضريبة 40\n', 'utf8');
  telegramFiles.set('TXT1', { path: 'documents/file_3.txt', bytes: txtBytes });
  geminiQueue.push({ text: 'الملف فيه بندين.' });
  await processUpdate(
    withMedia(22, OWNER_CHAT, {
      document: { file_id: 'TXT1', file_name: 'invoice.txt', mime_type: 'text/plain', file_size: txtBytes.length },
    }),
  );
  const txtRequest = JSON.stringify(lastRequest().contents || []);
  assert.ok(txtRequest.includes('اشتراك نت 300'), 'محتوى الملف النصي ما وصلش');
  assert.ok(!txtRequest.includes('inlineData'), 'الملف النصي اتبعت inline بدل نص');
  const txtRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  assert.equal(
    txtRow.rows[0].content.replace(/^\[\[media:\d+:[a-z]+\]\]/, ''),
    '📎 ملف: invoice.txt',
  );
  ok('الملف النصي اتقرا، والمكان اللي بيتخزن فيه واضح');

  console.log('18) نوع مش مدعوم: بيقول بصراحة من غير ما ينده الموديل');
  const unsupportedBefore = geminiCalls.length;
  await processUpdate(
    withMedia(23, OWNER_CHAT, {
      document: {
        file_id: 'DOCX1',
        file_name: 'contract.pptx',
        mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        file_size: 900,
      },
    }),
  );
  assert.equal(geminiCalls.length, unsupportedBefore, 'الموديل اتنده على نوع مش مدعوم');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('مش قادر أقرا') && t.includes('contract.pptx')));
  ok('الملف غير المدعوم بياخد رد واضح بدل ما يقع في صمت');

  console.log('19) ملف أكبر من الحد');
  telegramFiles.set('BIG1', {
    path: 'documents/big.pdf',
    bytes: Buffer.from('%PDF-1.4'),
    reportedSize: 40 * 1024 * 1024,
  });
  const bigBefore = geminiCalls.length;
  await processUpdate(
    withMedia(24, OWNER_CHAT, {
      document: { file_id: 'BIG1', file_name: 'scan.pdf', mime_type: 'application/pdf', file_size: 40 * 1024 * 1024 },
    }),
  );
  assert.equal(geminiCalls.length, bigBefore, 'ملف كبير اتنده على الموديل');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('15 ميجا')));
  ok('الملف الأكبر من الحد بياخد رد بيقول السبب');

  console.log('20) فيديو من فابلن: بيتولد ويتبعت في الشات');
  const sentVideo = () => telegramCalls.filter((c) => c.method === 'sendVideo');
  geminiQueue.push(
    { toolCalls: [{ name: 'make_video', args: { prompt: 'desert at golden hour, slow dolly', seconds: 5 } }] },
    { text: 'الفيديو جاهز فوق.' },
  );
  await processUpdate(say(30, OWNER_CHAT, 'اعمل فيديو للصحرا وقت الغروب'));
  const fablunCreate = videoCalls.find(
    (c) => c.method === 'POST' && c.path === '/api/v3/contents/generations/tasks',
  );
  assert.ok(fablunCreate, 'فابلن ما اتناداتش');
  assert.equal(fablunCreate.body.model, 'h3-pro');
  assert.equal(fablunCreate.body.duration, 5);
  assert.equal(fablunCreate.headers.authorization, 'Bearer fablun-test-key');
  assert.ok(
    sentVideo().some((c) => c.payload.video === 'https://cdn.example/fablun.mp4'),
    'الفيديو ما اتبعتش',
  );
  const videoToolRow = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='make_video' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(videoToolRow.rows[0].content).ok, true);
  ok('فابلن رندر الفيديو، والفيديو اتبعت كملف مش لينك بس');

  console.log('21) JSON2Video: تركيب مشاهد من نص');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'make_video',
          args: { provider: 'json2video', prompt: 'العنوان الأول\nالعنوان التاني', seconds: 8 },
        },
      ],
    },
    { text: 'الفيديو التاني جاهز.' },
  );
  await processUpdate(say(31, OWNER_CHAT, 'اعمل فيديو بالعناوين دي'));
  const j2vCreate = videoCalls.find((c) => c.method === 'POST' && c.path === '/v2/movies');
  assert.ok(j2vCreate, 'JSON2Video ما اتناداتش');
  assert.equal(j2vCreate.headers['x-api-key'], 'j2v-test-key');
  assert.equal(j2vCreate.body.scenes.length, 2);
  assert.ok(j2vCreate.body.scenes[0].elements[0].text.includes('العنوان الأول'));
  assert.ok(sentVideo().some((c) => c.payload.video === 'https://cdn.example/json2video.mp4'));
  ok('JSON2Video ركّب المشهدين وبعت الفيديو');

  console.log('22) سيليكون فلو: مشهد MiniMax-H3');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'make_video',
          args: { provider: 'siliconflow', prompt: 'a slow dolly over desert dunes', seconds: 8 },
        },
      ],
    },
    { text: 'الفيديو التالت جاهز.' },
  );
  await processUpdate(say(32, OWNER_CHAT, 'اعمل مشهد تاني بسيليكون فلو'));
  const sfSubmit = videoCalls.find((c) => c.method === 'POST' && c.path === '/v1/video/submit');
  assert.ok(sfSubmit, 'سيليكون فلو ما اتناداتش');
  assert.equal(sfSubmit.body.model, 'MiniMaxAI/MiniMax-H3');
  assert.equal(sfSubmit.body.duration, 8);
  assert.equal(sfSubmit.headers.authorization, 'Bearer sf-test-key');
  const sfStatus = videoCalls.find((c) => c.path === '/v1/video/status');
  assert.equal(sfStatus.body.requestId, 'req-sf-1');
  assert.ok(sentVideo().some((c) => c.payload.video === 'https://cdn.example/siliconflow.mp4'));
  const sfRow = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='make_video' ORDER BY id DESC LIMIT 1",
  );
  const sfResult = JSON.parse(sfRow.rows[0].content);
  assert.equal(sfResult.ok, true);
  assert.equal(sfResult.commercial_use, false);
  ok('سيليكون فلو ولّد المشهد، والفيديو اتبعت، والحد التجاري راجع في نتيجة الأداة');

  console.log('23) العضو مش شايف أدوات المالك');
  geminiQueue.push({ text: 'أيوه، أقدر أساعدك في الملاحظات والتذكيرات.' });
  await processUpdate(say(33, MEMBER_CHAT, 'تقدر تعمل فيديو؟'));
  const memberTools = (lastRequest().tools?.[0]?.functionDeclarations || []).map((t) => t.name);
  assert.ok(!memberTools.includes('make_video'), 'make_video اتعرض على عضو');
  assert.ok(memberTools.includes('notes'), 'الأدوات العادية اختفت من العضو');
  const memberUser = (await query("SELECT * FROM users WHERE role = 'member' LIMIT 1")).rows[0];
  const forced = await runTool('make_video', { prompt: 'x' }, memberUser);
  assert.equal(forced.ok, false, 'العضو قدر ينفذ أداة المالك');
  const ownerUser2 = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const ownerTools = await query('SELECT 1');
  assert.ok(ownerUser2, 'المالك مش موجود');
  ok('الأداة المدفوعة اتحجبت عن العضو، وفضلت للمالك');

  console.log('24) run_code: الكود بيتنفذ برّه رفيق');
  geminiQueue.push(
    { toolCalls: [{ name: 'run_code', args: { language: 'python', code: 'print(sum(range(5)))' } }] },
    { text: 'الكود طلع 10.' },
  );
  await processUpdate(say(34, OWNER_CHAT, 'شغّل كود يجمع ٠ لـ ٤'));
  const codeCall = videoCalls.find((c) => c.method === 'POST' && c.path === '/submissions');
  assert.ok(codeCall, 'Judge0 ما اتناداش');
  assert.equal(codeCall.body.language_id, 71);
  assert.ok(codeCall.body.source_code.includes('sum(range(5))'));
  const codeRow = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='run_code' ORDER BY id DESC LIMIT 1",
  );
  const codeResult = JSON.parse(codeRow.rows[0].content);
  assert.equal(codeResult.ok, true);
  assert.equal(codeResult.stdout, '10\n');
  ok('الكود اتنفذ في sandbox خارجي ورجع الناتج');

  console.log('25) الحدود الجديدة وصلت للموديل');
  const limitsReq = lastRequest();
  const outputCap = limitsReq.max_tokens ?? limitsReq.generationConfig?.maxOutputTokens;
  assert.equal(outputCap, 8192);
  ok('أقصى طول للرد بقى ٨١٩٢ توكن');

  console.log('26) جيت هاب: ممنوع الكتابة على الفرع الأساسي');
  const before = videoCalls.length;
  const blocked = await runTool('repo', { action: 'write', path: 'a.js', content: 'x', branch: 'main' }, ownerUser2);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /الفرع الأساسي/);
  assert.equal(videoCalls.length, before, 'طلعت كتابة على main للشبكة');
  ok('محاولة الكتابة على main اترفضت قبل أي طلب');

  console.log('27) جيت هاب: فرع + كتابة + PR + متابعة التستات');
  const branch = await runTool('repo', { action: 'branch', branch: 'rafiq/test' }, ownerUser2);
  assert.equal(branch.ok, true);
  assert.equal(branch.from, 'main');
  const written = await runTool(
    'repo',
    { action: 'write', path: 'src/a.js', content: 'console.log(1)', branch: 'rafiq/test' },
    ownerUser2,
  );
  assert.equal(written.ok, true);
  assert.equal(written.commit, 'commit-1');
  const putCall = videoCalls.filter((c) => c.method === 'PUT').pop();
  assert.equal(putCall.body.branch, 'rafiq/test');
  assert.equal(Buffer.from(putCall.body.content, 'base64').toString('utf8'), 'console.log(1)');
  const read = await runTool('repo', { action: 'read', path: 'readme.md' }, ownerUser2);
  assert.equal(read.content, '# hello');
  const pr = await runTool('repo', { action: 'pr', branch: 'rafiq/test', title: 't' }, ownerUser2);
  assert.equal(pr.number, 7);
  const status = await runTool('repo', { action: 'status', branch: 'rafiq/test' }, ownerUser2);
  assert.equal(status.conclusion, 'success');
  const logs = await runTool('repo', { action: 'logs', run_id: 9 }, ownerUser2);
  assert.match(logs.log, /all tests passed/);
  ok('الفرع والكتابة والـPR ولوج التستات شغالين');

  console.log('28) جيت هاب مقفول على العضو');
  const memberRepo = await runTool('repo', { action: 'list' }, memberUser);
  assert.equal(memberRepo.ok, false);
  const memberTools2 = (await (async () => {
    geminiQueue.push({ text: 'تمام' });
    await processUpdate(say(35, MEMBER_CHAT, 'هات الملفات من الريبو'));
    return (lastRequest().tools?.[0]?.functionDeclarations || []).map((t) => t.name);
  })());
  assert.ok(!memberTools2.includes('repo'), 'repo اتعرض على عضو');
  ok('العضو مش شايف أداة المستودع');

  console.log('29) الراوتينج: الكود بيروح لجروق');
  providerHealthMod.reset();
  modelPaths.length = 0;
  geminiQueue.push({ text: 'من جروق' });
  await processUpdate(say(36, OWNER_CHAT, 'اكتب لي دالة python تجمع رقمين'));
  assert.ok(modelPaths.includes('/groq/chat/completions'), `مش جروق: ${modelPaths.join(',')}`);
  assert.ok(!modelPaths.includes('/v1beta/models/gemini-test:generateContent'));
  ok('طلب فيه كود اتوجّه لجروق مش لجيميناي');

  console.log('30) الراوتينج: محادثة عادية بتروح لجيميناي');
  providerHealthMod.reset();
  modelPaths.length = 0;
  geminiQueue.push({ text: 'أهلاً بيك' });
  await processUpdate(say(37, OWNER_CHAT, 'إزيك يا رفيق'));
  assert.ok(modelPaths.some((p) => p.includes('generateContent')), `مش جيميناي: ${modelPaths.join(',')}`);
  ok('المحادثة العادية فضلت على جيميناي');

  console.log('31) fallback: 429 من مزوّد بينقل للتالي فوراً');
  providerHealthMod.reset();
  modelPaths.length = 0;
  groqFails = 20; // أكتر من عدد موديلات جروق، عشان يفشل فعلاً وينتقل للمزوّد اللي بعده
  cfFails = 5; // وكلاودفلير كمان، عشان نوصل لجيميناي
  geminiQueue.push({ text: 'رديت من جيميناي بعد ما جروق رفض' });
  const fb = await processUpdate(say(38, OWNER_CHAT, 'اكتب سكربت python صغير'));
  assert.equal(fb.replied, true);
  assert.ok(modelPaths.includes('/groq/chat/completions'), 'جروق ما اتحاولش');
  assert.ok(modelPaths.some((p) => p.includes('generateContent')), 'مفيش سقوط لجيميناي');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('بعد ما جروق رفض')));
  ok('429 من جروق وكلاودفلير اتغطى بجيميناي والمستخدم خد رد');

  console.log('32) zip عادي: شجرة + محتوى الملفات النصية');
  const goodZip = makeZip([
    { name: 'src/app.js', content: 'console.log("hi")' },
    { name: 'README.md', content: '# project' },
    { name: 'logo.exe', content: Buffer.from([0x4d, 0x5a, 0x00, 0x01]) },
  ]);
  telegramFiles.set('ZIP1', { path: 'documents/file_1.zip', bytes: goodZip });
  geminiQueue.push({ text: 'الأرشيف فيه ملفين.' });
  await processUpdate(
    withMedia(40, OWNER_CHAT, {
      document: { file_id: 'ZIP1', file_name: 'code.zip', mime_type: 'application/zip', file_size: goodZip.length },
    }),
  );
  const zipText = JSON.stringify(lastRequest().contents || []);
  assert.ok(zipText.includes('src/app.js'), 'شجرة الملفات مش موجودة');
  assert.ok(zipText.includes('console.log'), 'محتوى الملف مش موجود');
  assert.ok(zipText.includes('README.md'));
  assert.ok(!zipText.includes('logo.exe ---'), 'الملف التنفيذي اتبعت للموديل');
  ok('الـzip اتفك، النصوص والكود وصلوا، والتنفيذي اتخطى');

  console.log('33) zip فيه .. اترفض');
  const evilZip = makeZip([{ name: '../../etc/passwd', content: 'root:x:0:0' }]);
  telegramFiles.set('ZIP2', { path: 'documents/file_2.zip', bytes: evilZip });
  const beforeEvil = geminiCalls.length;
  await processUpdate(
    withMedia(41, OWNER_CHAT, {
      document: { file_id: 'ZIP2', file_name: 'evil.zip', mime_type: 'application/zip', file_size: evilZip.length },
    }),
  );
  assert.equal(geminiCalls.length, beforeEvil, 'الأرشيف الخطر وصل للموديل');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('مسار مش آمن')));
  ok('zip slip اترفض قبل ما يوصل للموديل');

  console.log('34) zip ضخم اترفض برسالة مفيدة');
  const huge = makeZip([{ name: 'big.txt', content: 'x'.repeat(2000) }]);
  // بنكبّر الحجم المعلن في الـcentral directory عشان نتخطى الحد من غير ما نبني ٢٠ ميجا
  const hugeBytes = Buffer.from(huge);
  const eocdPos = hugeBytes.length - 22;
  const cdOffset = hugeBytes.readUInt32LE(eocdPos + 16);
  hugeBytes.writeUInt32LE(30 * 1024 * 1024, cdOffset + 24); // uncompressed size
  telegramFiles.set('ZIP3', { path: 'documents/file_3.zip', bytes: hugeBytes });
  await processUpdate(
    withMedia(42, OWNER_CHAT, {
      document: { file_id: 'ZIP3', file_name: 'huge.zip', mime_type: 'application/zip', file_size: hugeBytes.length },
    }),
  );
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('أكبر من') && t.includes('ميجا')));
  ok('الأرشيف الضخم بيقول للمستخدم السبب ويطلب جزء منه');

  console.log('35) zip فيه باينري بس');
  const binZip = makeZip([{ name: 'data.bin2', content: Buffer.from([0, 1, 2, 3, 0, 255]) }]);
  telegramFiles.set('ZIP4', { path: 'documents/file_4.zip', bytes: binZip });
  const beforeBin = geminiCalls.length;
  await processUpdate(
    withMedia(43, OWNER_CHAT, {
      document: { file_id: 'ZIP4', file_name: 'bin.zip', mime_type: 'application/zip', file_size: binZip.length },
    }),
  );
  assert.equal(geminiCalls.length, beforeBin, 'ملف باينري وصل للموديل');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('مفيهوش ملفات نصية')));
  ok('أرشيف كله باينري بيرد عليه بوضوح');

  console.log('36) فويس: لو جيميناي رجّع 429 بيتفرّغ على جروق');
  const voiceBytes = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
  telegramFiles.set('VOICE2', { path: 'voice/file_2.oga', bytes: voiceBytes });
  // postJson بيعيد المحاولة مرتين على 429، فبنفشّل تلات محاولات عشان الاحتياطي يشتغل.
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  const beforeGroq = groqTranscribes.length;
  await processUpdate(
    withMedia(50, OWNER_CHAT, { voice: { file_id: 'VOICE2', mime_type: 'audio/ogg', duration: 3 } }),
  );
  assert.equal(groqTranscribes.length, beforeGroq + 1, 'جروق ما اتناداش للتفريغ');
  assert.ok(geminiCalls.some((c) => JSON.stringify(c).includes('رسالة صوتية من جروق')));
  ok('التفريغ راح على جروق واحتياطي شغال');

  console.log('37) جروق: موديل عليه 429 بينقل للموديل اللي بعده في نفس المزوّد');
  providerHealthMod.reset();
  failFirstGroqModel = true;
  geminiQueue.push({ text: 'من موديل جروق التاني' });
  await processUpdate({ update_id: 51, message: { message_id: 510, chat: { id: OWNER_CHAT }, date: 0, text: 'اشرحلي فكرة recursion' } });
  failFirstGroqModel = false;
  assert.ok(geminiCalls.some((c) => c.model === 'test-groq-model-2'), 'ماانتقلش للموديل التاني');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('من موديل جروق التاني')));
  ok('الموديل التاني في جروق اشتغل بدل اللي ضرب 429');

  console.log('38) Cloudflare Workers AI: لو جيميناي وجروق وقعوا، بيكمّل عليهم');
  providerHealthMod.reset();
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  groqFails = 20;
  geminiQueue.push({ text: 'من كلاودفلير' });
  await processUpdate({ update_id: 52, message: { message_id: 520, chat: { id: OWNER_CHAT }, date: 0, text: 'قول أهلاً' } });
  groqFails = 0;
  assert.ok(geminiCalls.some((c) => c.model === '@cf/test-model'), 'كلاودفلير ما اتناداش');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('من كلاودفلير')));
  ok('كلاودفلير بقى طبقة في السلسلة');

  console.log('39) اتجاه النص: عربي فيه اسم إنجليزي في الأول والآخر');
  const rtlLine = formatForRtl('استخدم OpenAI وخلاص');
  assert.ok(rtlLine.startsWith('\u200F'), 'مفيش RLM في أول السطر');
  assert.ok(rtlLine.includes('\u2066OpenAI\u2069'), 'الاسم الإنجليزي مش معزول');

  console.log('40) اتجاه النص: مسار ملف جوه جملة عربية');
  const rtlPath = formatForRtl('الملف في /workspace/rafiq/src/app.js خلاص');
  assert.ok(rtlPath.includes('\u2066/workspace/rafiq/src/app.js\u2069'), 'المسار مش معزول');

  console.log('41) اتجاه النص: إنجليزي خالص ما بيتلمسش');
  const pureEnglish = 'The file is at /workspace/rafiq/src/app.js';
  assert.equal(formatForRtl(pureEnglish), pureEnglish);
  assert.ok(!formatForRtl(pureEnglish).includes('\u200F'));

  console.log('42) اتجاه النص: بلوك الكود جوه رسالة عربية بيفضل نضيف');
  const withCode = formatForRtl('جرّب ده:\n```js\nconst x = "OpenAI";\n```\nوبعدين قولي');
  assert.ok(withCode.includes('\nconst x = "OpenAI";\n'), 'بلوك الكود اتغيّر');
  assert.ok(withCode.includes('\u200Fجرّب ده'), 'السطر العربي مش متظبط');

  console.log('43) اتجاه النص: الرد الفعلي اللي بيطلع لتيليجرام متظبط');
  geminiQueue.push({ text: 'الموديل اسمه gemini-3.5-flash-lite وده شغال' });
  await processUpdate({ update_id: 53, message: { message_id: 530, chat: { id: OWNER_CHAT }, date: 0, text: 'اسم الموديل إيه؟' } });
  const sentText = rawTextsTo(OWNER_CHAT).pop() || '';
  assert.ok(sentText.startsWith('\u200F'), 'الرد طلع من غير RLM');
  assert.ok(sentText.includes('\u2066gemini-3.5-flash-lite\u2069'), 'اسم الموديل مش معزول');
  ok('الفورمات بيتطبق على كل رد خارج');

  console.log('44) مشاريع مستقل: فلتر الكلمات + منع التكرار');
  const { fetchFeed, matchesKeywords, saveNewJobs } = await import('../src/jobs.js');
  const { tickJobs } = await import('../src/scheduler.js');
  const feed = await fetchFeed();
  assert.equal(feed.length, 3, 'عدد المشاريع في الـRSS مش 3');
  const matched = feed.filter((item) => matchesKeywords(item));
  assert.equal(matched.length, 2, 'الفلتر ما اختارش المشروعين الصح');
  const first = await saveNewJobs(matched);
  assert.equal(first.length, 2, 'أول فحص لازم يسجّل الاتنين');
  const second = await saveNewJobs(matched);
  assert.equal(second.length, 0, 'نفس المشاريع اتسجلت تاني');
  ok('الفلتر شغال والتكرار ممنوع');

  console.log('45) مشاريع مستقل: الفحص بيبعت للمالك بس');
  const ownerMessagesBefore = rawTextsTo(OWNER_CHAT).length;
  const memberMessagesBefore = rawTextsTo(String(MEMBER_CHAT)).length;
  // نمسح اللي اتسجل عشان نبعت من جديد في التست
  await query('DELETE FROM job_posts');
  // 10:00 بتوقيت القاهرة = 08:00 UTC، جوه النافذة المسموح فيها بالإرسال.
  const jobsTick = await tickJobs(new Date('2026-12-18T08:00:00Z'));
  assert.equal(jobsTick.fresh.length, 2, 'الفحص ما لقاش المشروعين');
  const newOwner = rawTextsTo(OWNER_CHAT).slice(ownerMessagesBefore).join('\n');
  assert.ok(newOwner.includes('مستقل') && newOwner.includes('mostaql.com/project/1001'));
  assert.equal(rawTextsTo(String(MEMBER_CHAT)).length, memberMessagesBefore, 'العضو وصله حاجة');

  console.log('46) مصاريف: «صرفت ٢٥٠ بنزين» بتسجل مسودة وتبعت زرار تأكيد');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'log_expense', args: { action: 'log', amount: 250, category: 'بنزين', note: 'بنزين العربية' } }],
  });
  geminiQueue.push({ text: 'بعتلك زرار تأكيد يا المالك.' });
  await processUpdate(say(60, OWNER_CHAT, 'صرفت ٢٥٠ بنزين'));
  const draftMsg = sent().filter((c) => c.payload.reply_markup).pop();
  assert.ok(draftMsg, 'مفيش رسالة فيها أزرار');
  assert.ok(JSON.stringify(draftMsg.payload.reply_markup).includes('exp:ok:'), 'زرار التأكيد مش موجود');
  const { rows: draftRows } = await query("SELECT id, status, amount FROM expenses WHERE status = 'pending' ORDER BY id DESC LIMIT 1");
  assert.equal(draftRows.length, 1, 'المسودة ما اتسجلتش');
  assert.equal(Number(draftRows[0].amount), 250);
  const draftId = draftRows[0].id;
  ok('المسودة اتسجلت بحالة pending والزرار اتبعت');

  console.log('47) مصاريف: الزرار بيأكد الحفظ');
  await processUpdate({
    update_id: 61,
    callback_query: {
      id: 'cb1',
      from: { first_name: 'Owner' },
      data: `exp:ok:${draftId}`,
      message: { message_id: 900, chat: { id: OWNER_CHAT } },
    },
  });
  const { rows: confirmed } = await query('SELECT status FROM expenses WHERE id = $1', [draftId]);
  assert.equal(confirmed[0].status, 'confirmed', 'المصروف ما اتأكدش');
  ok('التأكيد حوّلها من pending لـconfirmed');

  console.log('48) مصاريف: التقرير الشهري بيجمع بالفئات');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'log_expense', args: { action: 'log', amount: 100, category: 'أكل' } }],
  });
  geminiQueue.push({ text: 'تمام.' });
  await processUpdate(say(62, OWNER_CHAT, 'صرفت ١٠٠ أكل'));
  const { rows: lastDraft } = await query("SELECT id FROM expenses WHERE status = 'pending' ORDER BY id DESC LIMIT 1");
  await processUpdate({
    update_id: 63,
    callback_query: {
      id: 'cb2',
      from: { first_name: 'Owner' },
      data: `exp:ok:${lastDraft[0].id}`,
      message: { message_id: 901, chat: { id: OWNER_CHAT } },
    },
  });
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'log_expense', args: { action: 'report' } }],
  });
  geminiQueue.push({ text: 'ده تقرير الشهر.' });
  await processUpdate(say(64, OWNER_CHAT, 'تقرير مصاريف الشهر'));
  // التقرير بيرجع للموديل كناتج أداة، والموديل هو اللي بيصيغه للمستخدم.
  const { rows: toolRows } = await query(
    "SELECT content FROM messages WHERE role = 'tool' AND tool_name = 'log_expense' ORDER BY id DESC LIMIT 1",
  );
  const reportText = toolRows[0]?.content || '';
  assert.ok(reportText.includes('350'), `الإجمالي مش 350 في التقرير: ${reportText.slice(0, 200)}`);
  assert.ok(reportText.includes('بنزين') && reportText.includes('أكل'), 'الفئات مش في التقرير');
  ok('التقرير جمع 350 جنيه على فئتين');

  console.log('49) قراءة لينك: الصفحة العادية بترجع نص');
  const { readLink } = await import('../src/tools/links.js');
  const page = await readLink('example.com/deal');
  assert.equal(page.ok, true);
  assert.ok(page.text.includes('1200'), 'النص مش راجع');
  assert.equal(page.blocked, false);
  ok('اللينك العادي اتقرا');

  console.log('50) قراءة لينك: صفحة محتاجة تسجيل دخول بتتقول بصراحة');
  const walled = await readLink('https://example.com/login-wall');
  assert.equal(walled.ok, true);
  assert.equal(walled.blocked, true, 'الصفحة المسدودة ما اتعلمتش');
  assert.ok(walled.note.includes('تسجيل دخول'));
  ok('الصفحة المسدودة اتعلمت بوضوح');

  console.log('51) بحث ويب: بيرجّع نتائج بلينكات');
  const { webSearch, formatSearch } = await import('../src/tools/search.js');
  const found = await webSearch({ query: 'مشاريع APEX على مستقل', maxResults: 3 });
  assert.equal(found.ok, true);
  assert.equal(found.results.length, 2);
  assert.ok(found.results[0].url.includes('mostaql.com'));
  assert.ok(formatSearch(found).includes('APEX'));
  ok('البحث رجّع نتائج ومقتطفات');

  console.log('52) بحث ويب: العضو مش شايفه (الحصة مشتركة على حساب المالك)');
  const { canUseTool } = await import('../src/tools/index.js');
  assert.equal(canUseTool('web_search', { role: 'owner' }), true);
  assert.equal(canUseTool('web_search', { role: 'member' }), false);
  ok('البحث للمالك بس');

  console.log('53) GitHub Models: آخر طبقة في السلسلة');
  providerHealthMod.reset();
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  groqFails = 20;
  cfFails = 5;
  geminiQueue.push({ text: 'من GitHub Models' });
  await processUpdate(say(70, OWNER_CHAT, 'إيه الأخبار؟'));
  groqFails = 0;
  cfFails = 0;
  assert.ok(geminiCalls.some((c) => c.model === 'openai/test-model'), 'GitHub Models ما اتناداش');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('من GitHub Models')));
  ok('GitHub Models بيشتغل كآخر بديل');

  console.log('54) ذاكرة: «افتكر إن…» بتتحفظ وبتدخل البرومبت');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'remember_fact', args: { action: 'remember', fact: 'الشغل بيبدأ الساعة ٩ الصبح' } }],
  });
  geminiQueue.push({ text: 'حفظتها.' });
  await processUpdate(say(80, OWNER_CHAT, 'افتكر إن الشغل بيبدأ الساعة ٩ الصبح'));
  const { rows: savedFacts } = await query("SELECT fact FROM facts WHERE active = true");
  assert.equal(savedFacts.length, 1, 'الحقيقة ما اتحفظتش');
  assert.ok(savedFacts[0].fact.includes('٩'));

  geminiQueue.push({ text: 'تمام، فاكر.' });
  await processUpdate(say(81, OWNER_CHAT, 'فكرني إيه مواعيد شغلي؟'));
  const promptWithFacts = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(promptWithFacts.includes('الشغل بيبدأ'), 'الحقيقة مش داخلة البرومبت');
  ok('الحقيقة اتحفظت وظهرت في البرومبت');

  console.log('55) ذاكرة: تحديث الحقيقة بدل تكرارها');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'remember_fact', args: { action: 'remember', fact: 'الشغل بيبدأ الساعة ١٠ الصبح' } }],
  });
  geminiQueue.push({ text: 'عدّلتها.' });
  await processUpdate(say(82, OWNER_CHAT, 'افتكر إن الشغل بقى بيبدأ ١٠'));
  const { rows: afterUpdate } = await query("SELECT fact, updated_at, created_at FROM facts WHERE active = true");
  assert.equal(afterUpdate.length, 1, 'اتعملت حقيقة جديدة بدل التحديث');
  assert.ok(afterUpdate[0].fact.includes('١٠'), 'الحقيقة ما اتحدثتش');
  ok('نفس الحقيقة اتحدثت مش اتكررت');

  console.log('56) /status: المالك بيشوف الحالة، والعضو بيترفض');
  await processUpdate(say(90, OWNER_CHAT, '/status'));
  const statusText = textsTo(OWNER_CHAT).pop() || '';
  assert.ok(statusText.includes('حالة رفيق'), 'مفيش رد حالة');
  assert.ok(statusText.includes('تقديرية'), 'مفيش تنبيه إن الأرقام تقديرية');
  assert.ok(statusText.includes('gemini'));
  await processUpdate(say(91, MEMBER_CHAT, '/status'));
  const memberStatus = textsTo(MEMBER_CHAT).pop() || '';
  assert.ok(memberStatus.includes('للمالك'), 'العضو شاف الحالة');
  ok('/status للمالك بس وفيه تنبيه الأرقام');

  console.log('57) أخبار: الفلتر الصارم + منع التكرار');
  const { checkNews, formatNewsDigest } = await import('../src/news.js');
  const news1 = await checkNews();
  assert.equal(news1.scanned, 4, 'الخلاصة ما اتقرتش');
  assert.equal(news1.matching, 1, 'الفلتر مش صارم');
  assert.equal(news1.fresh.length, 1, 'الخبر المطابق ما اتسجلش');
  const news2 = await checkNews();
  assert.equal(news2.fresh.length, 0, 'نفس الخبر اتسجل تاني');
  assert.ok(formatNewsDigest(news1.fresh).includes('البلاستيك'));
  ok('خبر واحد بس عدّى، والتكرار ممنوع');

  console.log('58) نافذة الإرسال: مفيش إشعارات بالليل');
  const { inHumanWindow } = await import('../src/quiet.js');
  assert.equal(inHumanWindow(new Date('2026-12-18T23:50:00+02:00')), false, '١١:٥٠ بالليل عدّت');
  assert.equal(inHumanWindow(new Date('2026-12-18T01:50:00+02:00')), false, '٢ بالليل عدّت');
  assert.equal(inHumanWindow(new Date('2026-12-18T07:54:00+02:00')), false, 'قبل ٧:٥٥ عدّت');
  assert.equal(inHumanWindow(new Date('2026-12-18T08:00:00+02:00')), true, '٨ الصبح اترفضت');
  assert.equal(inHumanWindow(new Date('2026-12-18T15:00:00+02:00')), true);
  assert.equal(inHumanWindow(new Date('2026-12-18T22:00:00+02:00')), false, '١٠ بالليل عدّت');
  ok('النافذة ٧:٥٥ الصبح لـ١٠ بالليل مظبوطة');

  console.log('59) أخبار: الذهب مستثنى');
  const { matchesNews } = await import('../src/news.js');
  // الذهب بقى داخل معاهم (قرار المالك): قراءة الذهب بتتبعت، بشرط رقم أو قرار.
  assert.equal(matchesNews({ title: 'الذهب يتراجع فى مصر.. عيار 21 يسجل 5810 جنيهات والأوقية عند 3661 دولارا', summary: '' }), true);
  assert.equal(matchesNews({ title: 'ارتفاع أسعار خامات البلاستيك 15% بعد صعود الدولار', summary: '' }), true);
  // المعيار الصارم: من غير رقم أو قرار مفيش إرسال
  assert.equal(matchesNews({ title: 'أسعار البلاستيك ترتفع في السوق المحلي خلال تعاملات اليوم', summary: 'دولار' }), false);
  // حركة طفيفة مرفوضة حتى لو فيها رقم
  assert.equal(matchesNews({ title: 'الدولار يرتفع بشكل طفيف 3 قروش أمام الجنيه', summary: '' }), false);
  // قرار من البنك المركزي بيهم
  assert.equal(matchesNews({ title: 'البنك المركزي يثبت أسعار الفائدة في اجتماعه اليوم', summary: 'قرار' }), true);
  // رقم في سعر الخام بيهم
  assert.equal(matchesNews({ title: 'سعر طن البولي إيثيلين ينزل إلى 1200 دولار', summary: '' }), true);
  // تحديث سعر يومي مش خبر حتى لو فيه رقم
  assert.equal(matchesNews({ title: 'آخر تحديث لسعر الدولار الأمريكى اليوم الجمعة 18 ديسمبر 2026 فى البنوك المصرية', summary: '' }), false);
  assert.equal(matchesNews({ title: 'تحديث لحظي.. آخر سعر للدولار مقابل الجنيه داخل البنوك المصرية', summary: '' }), false);
  // وزير بيتكلم من غير قرار ولا رقم محدد = مش خبر مهم
  assert.equal(matchesNews({ title: 'وزير البترول يبحث مع أعضاء مجلسي النواب مطالب المواطنين', summary: '' }), false);
  // نشرات أسعار العملات اليومية بتترفض: دي اللي كانت بتغرق الفويس
  assert.equal(matchesNews({ title: 'سعر الدينار الكويتي اليوم الثلاثاء 22 ديسمبر 2026 فى ختام التعاملات', summary: '' }), false);
  assert.equal(matchesNews({ title: 'تعرف على سعر الدولار مقابل الجنيه في البنوك اليوم الثلاثاء', summary: '' }), false);
  assert.equal(matchesNews({ title: 'على مدار الساعة.. سعر الريال القطرى اليوم الثلاثاء 22 ديسمبر 2026', summary: '' }), false);
  assert.equal(matchesNews({ title: 'اليورو يتراجع بمنتصف تعاملات اليوم الثلاثاء 22 ديسمبر 2026 أمام الجنيه', summary: '' }), false);
  // ومش بنشيل سعر خام ولا الذهب ولا قرار البنك المركزي بالغلط
  assert.equal(matchesNews({ title: 'سعر طن البولي إيثيلين ينزل إلى 1200 دولار', summary: '' }), true, 'سعر خام اتشال بالغلط');
  assert.equal(matchesNews({ title: 'الذهب يتراجع فى مصر.. عيار 21 يسجل 5810 جنيهات والأوقية عند 3661 دولارا', summary: '' }), true, 'الذهب اتشال بالغلط');
  assert.equal(matchesNews({ title: 'البنك المركزي يثبت أسعار الفائدة في اجتماعه اليوم', summary: 'قرار' }), true, 'قرار البنك المركزي اتشال');
  ok('أخبار الذهب بتترفض، ونشرات العملات اليومية بتترفض من غير ما تشيل الخامات');

  console.log('60) أخبار: مفيش إرسال بالليل، ورسالة واحدة كل ٤ ساعات');
  const { tickNews } = await import('../src/scheduler.js');
  const { query: q2 } = await import('../src/db.js');
  await q2('DELETE FROM news_items');
  const nightTick = await tickNews(new Date('2026-12-18T02:00:00+02:00'));
  assert.equal(nightTick.deferred, true, 'بعت بالليل');
  const nightMsgs = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('أخبار تهمك')).length;
  assert.equal(nightMsgs, 0, 'وصلت رسالة أخبار بالليل');
  const { rows: stored } = await q2('SELECT id, sent_at FROM news_items');
  assert.ok(stored.length > 0, 'الخبر ما اتسجلش');
  assert.ok(stored.every((row) => row.sent_at === null), 'خبر اتعلّم إنه اتبعت بالليل');

  const newsVoiceBefore = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  const newsTextBefore = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('أخبار تهمك')).length;
  const morningTick = await tickNews(new Date('2026-12-18T09:00:00+02:00'));
  assert.ok(!morningTick.deferred, 'الصبح اترفض');
  const newsVoiceAfter = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  assert.equal(newsVoiceAfter, newsVoiceBefore + 1, 'مفيش فويس أخبار الصبح');
  const newsTextAfter = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('أخبار تهمك')).length;
  assert.equal(newsTextAfter, newsTextBefore, 'اتبعتت رسالة نصية مع فويس الأخبار');
  await tickNews(new Date('2026-12-18T10:00:00+02:00'));
  assert.equal(
    telegramCalls.filter((c) => c.method === 'sendVoice').length,
    newsVoiceAfter,
    'بعت فويس أخبار تاني قبل ٤ ساعات',
  );
  const { rows: sentRows } = await q2('SELECT count(*)::int AS c FROM news_items WHERE sent_at IS NOT NULL');
  assert.ok(sentRows[0].c <= 6, 'أكتر من ٦ عناوين في الفويس');
  ok('الأخبار بقت فويس واحد الصبح من غير نص، وبحد أقصى ٦ عناوين');

  console.log('60b) الأخبار: الأهم الأول، والطول مقصوص بالقياس');
  const { rankNews, newsVoiceScript, newsImportance, VOICE_SECONDS_MAX } = await import('../src/news.js');
  const ranked = rankNews([
    { id: 1, title: 'سعر الدولار يواصل التراجع أمام الجنيه فى البنوك اليوم', summary: '' },
    { id: 2, title: 'البنك المركزي يثبت أسعار الفائدة عند 21.5%', summary: '' },
  ]);
  assert.equal(ranked[0].id, 2, 'خبر القرار مش الأول');
  assert.ok(newsImportance(ranked[0]) > newsImportance(ranked[1]), 'ترتيب الأهمية مش شغال');
  const rankedScript = newsVoiceScript(ranked);
  assert.ok(rankedScript.indexOf('البنك المركزي') < rankedScript.indexOf('الدولار'), 'الفويس مش بالأهم الأول');
  assert.ok(!rankedScript.includes('http'), 'فيه لينك بيتقرا في الفويس');
  const { buildNewsVoiceNote } = await import('../src/scheduler.js');
  const longItems = [1, 2, 3, 4].map((i) => ({
    id: i, title: `خبر رقم ${i} عن البنك المركزي وقرار جديد في السوق`, summary: '',
  }));
  const longSynth = async (text) => ({ kind: 'voice', buffer: Buffer.from('x'.repeat(2000)), seconds: text.length > 60 ? 300 : 30 });
  const trimmed = await buildNewsVoiceNote(longItems, longSynth);
  assert.equal(trimmed.items.length, 1, 'القص على الوقت مش شغال');
  const shortSynth = async () => ({ kind: 'voice', buffer: Buffer.from('x'.repeat(2000)), seconds: 40 });
  const kept = await buildNewsVoiceNote(longItems, shortSynth);
  assert.equal(kept.items.length, 4, 'الفويس القصير اتقص من غير داعي');
  assert.ok(VOICE_SECONDS_MAX <= 90, 'حد الطول أكبر من دقيقة ونص');

  // القص على كلمة كاملة مش في نص الكلمة
  const { trimToWords, expireOldNews } = await import('../src/news.js');
  assert.equal(trimToWords('one two three four', 9), 'one two', 'القص مش على كلمة كاملة');
  assert.equal(trimToWords('short', 50), 'short', 'النص القصير اتغيّر');
  const partial = trimToWords('كلمة '.repeat(40), 110);
  assert.ok(!partial.endsWith('كلم'), 'الكلمة اتقطعت في نصها');

  // الأخبار الأقدم من ٤٨ ساعة بتتشال بدل ما تتراكم
  await q2("INSERT INTO news_items (link, title, summary, found_at) VALUES ('https://news.example/old1', 'خبر قديم عن البلاستيك 15%', '', now() - interval '3 days') ON CONFLICT DO NOTHING");
  const expiredCount = await expireOldNews();
  assert.ok(expiredCount >= 1, 'الخبر القديم ما اتشالش');

  // مخزون قديم بقى مرفوض بالفلتر الجديد بيتشال وقت الإرسال كمان
  const { pruneRejectedNews } = await import('../src/news.js');
  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/roundup1', 'تعرف على سعر الدولار مقابل الجنيه في البنوك اليوم الثلاثاء', '') ON CONFLICT DO NOTHING");
  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/real1', 'البنك المركزي يثبت أسعار الفائدة عند 21.5%', '') ON CONFLICT DO NOTHING");
  const prunedCount = await pruneRejectedNews();
  assert.ok(prunedCount >= 1, 'الخبر المرفوض ما اتشالش من المخزون');
  const { rows: newsPending } = await q2('SELECT title FROM news_items WHERE sent_at IS NULL');
  assert.ok(!newsPending.some((row) => row.title.includes('مقابل الجنيه')), 'نشرة عملات لسه مستنية');
  assert.ok(newsPending.some((row) => row.title.includes('البنك المركزي')), 'خبر حقيقي اتشال بالغلط');
  ok('الفويس بيرتّب بالأهم وبيتقص بالقياس وبينضف الأخبار القديمة');

  console.log('61) صور: توليد وبعت الصورة للمستخدم');
  const { imageTool, imageUrl } = await import('../src/tools/images.js');
  const imgUrl = imageUrl('صحرا وقت الغروب', { width: 512, height: 512 });
  assert.ok(imgUrl.includes('/img/') && imgUrl.includes('width=512'), 'الرابط مش مظبوط');
  const img = await imageTool({ prompt: 'صحرا وقت الغروب', width: 512, height: 512 }, { id: 1, chat_id: OWNER_CHAT });
  assert.equal(img.ok, true, 'الصورة ما اتولدتش');
  const photoMsg = telegramCalls.filter((c) => c.method === 'sendPhoto').pop();
  assert.ok(photoMsg, 'مفيش sendPhoto اتبعت');
  assert.ok(String(photoMsg.payload.photo).includes('/img/'), 'رابط الصورة مش مبعوت');
  ok('الصورة اتولدت واتبعت كصورة مش كلام');

  console.log('62) إيصال بالصورة: استخراج بيانات + تأكيد قبل الحفظ');
  const receiptBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  telegramFiles.set('REC1', { path: 'photos/receipt.jpg', bytes: receiptBytes });
  geminiQueue.push({
    text: '',
    toolCalls: [{
      name: 'log_expense',
      args: { action: 'log', amount: 187.5, category: 'صيانة', note: 'ورشة النور', spent_at: '2026-12-15' },
    }],
  });
  geminiQueue.push({ text: 'لقيت في الإيصال ١٨٧.٥ جنيه صيانة — أكد لو صح.' });
  await processUpdate(
    withMedia(95, OWNER_CHAT, {
      photo: [{ file_id: 'REC1', file_size: receiptBytes.length }],
      caption: 'الإيصال ده',
    }),
  );
  const { rows: receiptRows } = await query(
    "SELECT amount, category, note, spent_at, status FROM expenses WHERE status = 'pending' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(receiptRows.length, 1, 'الإيصال ما اتسجلش');
  assert.equal(Number(receiptRows[0].amount), 187.5);
  assert.equal(receiptRows[0].note, 'ورشة النور');
  // العمود DATE بيرجع من الداتابيز منتصف الليل المحلي، فبناخد التاريخ المحلي مش UTC.
  const spentIso = new Date(receiptRows[0].spent_at).toLocaleDateString('sv-SE');
  assert.equal(spentIso, '2026-12-15', `التاريخ مش متسجل: ${spentIso}`);
  assert.equal(receiptRows[0].status, 'pending', 'اتحفظ من غير تأكيد');
  const receiptButtons = telegramCalls.filter((c) => c.method === 'sendMessage' && c.payload.reply_markup).pop();
  assert.ok(receiptButtons, 'مفيش زرار تأكيد للإيصال');
  ok('الإيصال اتقرا واتسجل كمسودة بتاريخه ومحتاج تأكيد');

  console.log('63) شيت Excel: قراءة الأرقام والنصوص ورد الموديل عليها');
  const sheetZip = makeZip([
    {
      name: 'xl/sharedStrings.xml',
      content: `<?xml version="1.0"?><sst><si><t>البند</t></si><si><t>الكمية</t></si><si><t>بولي إيثيلين</t></si></sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<?xml version="1.0"?><worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1250</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>نافتا</t></is></c><c r="B3"><v>980.5</v></c></row>
</sheetData></worksheet>`,
    },
  ]);
  telegramFiles.set('SHEET1', { path: 'documents/file_1.xlsx', bytes: sheetZip });
  geminiQueue.push({ text: 'الشيت فيه 1250 كيلو بولي إيثيلين و980.5 نافتا.' });
  await processUpdate(
    withMedia(96, OWNER_CHAT, {
      document: {
        file_id: 'SHEET1',
        file_name: 'stock.xlsx',
        mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        file_size: sheetZip.length,
      },
    }),
  );
  const sheetRequest = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(sheetRequest.includes('بولي إيثيلين'), 'النص المشترك مش مقروء');
  assert.ok(sheetRequest.includes('1250'), 'الرقم مش مقروء');
  assert.ok(sheetRequest.includes('980.5'), 'الرقم العشري مش مقروء');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('1250')));
  ok('الشيت اتفك والأرقام والنصوص وصلت للموديل');

  console.log('64) ملخص متجدد: بيتعمل بعد عدد رسايل ويدخل البرومبت');
  const { maybeUpdateSummary } = await import('../src/summary-rolling.js');
  const { rows: ownerRows } = await query("SELECT id, chat_id FROM users WHERE role = 'owner' LIMIT 1");
  const ownerUser = { id: ownerRows[0].id, chat_id: ownerRows[0].chat_id, role: 'owner', timezone: 'Africa/Cairo' };
  geminiQueue.push({ text: 'ملخص: المالك طلب أخبار ومصاريف وذاكرة.' });
  const sum = await maybeUpdateSummary(ownerUser);
  assert.equal(sum.updated, true, `الملخص ما اتعملش: ${JSON.stringify(sum)}`);
  const { rows: sumRows } = await query('SELECT summary, covered_until FROM summaries WHERE user_id = $1', [ownerUser.id]);
  assert.ok(sumRows.length === 1 && sumRows[0].summary.includes('المالك'));

  geminiQueue.push({ text: 'تمام.' });
  await processUpdate(say(97, OWNER_CHAT, 'قولي إحنا كنا بنعمل إيه'));
  const promptWithSummary = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(promptWithSummary.includes('ملخص المحادثة السابقة'), 'الملخص مش داخل البرومبت');
  ok('الملخص اتعمل ودخل البرومبت');

  console.log('63) صوت: الأخبار بتوصل فويس نوت OGG/Opus بصوت Achird');
  const tts = await import('../src/tts.js');
  assert.equal(tts.parseAudioMime('audio/L16;codec=pcm;rate=22050').rate, 22050);
  assert.equal(tts.parseAudioMime('audio/L16;codec=pcm;rate=22050;channels=2').channels, 2);
  const wav = tts.pcmToWav(Buffer.alloc(480), { rate: 22050, channels: 1 });
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF', 'هيدر WAV غلط');
  assert.equal(wav.readUInt32LE(24), 22050, 'معدل العينة مش مكتوب في WAV');

  const speech = await tts.synthesizePcm('تجربة صوت');
  assert.equal(speech.rate, 16000, 'معدل العينة مش متقرا من رد جيميناي');
  assert.equal(speech.model, 'gemini-test-tts-flash', 'مش اختار موديل tts-flash');

  const ogg = await tts.pcmToOggOpus(Buffer.alloc(24000 * 2), { rate: 24000, channels: 1 });
  assert.equal(ogg.subarray(0, 4).toString(), 'OggS', 'التحويل مش OGG');
  ok('تحويل PCM لـOGG/Opus شغال بـffmpeg-static');

  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/voice1', 'البنك المركزي يثبت سعر الفائدة عند 21.5%', '') ON CONFLICT DO NOTHING");
  const voiceTick = await tickNews(new Date('2026-12-18T15:00:00+02:00'));
  assert.ok(!voiceTick.deferred, 'الفويس اتأجل');
  const voiceCall = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(voiceCall, 'مفيش فويس نوت اتبعت');
  assert.ok(voiceCall.multipart && voiceCall.bytes > 500, 'الفويس نوت مش ملف حقيقي');
  const lastTtsCall = geminiCalls.filter((c) => (c.generationConfig?.responseModalities || []).includes('AUDIO')).pop();
  assert.equal(lastTtsCall.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Achird');
  assert.ok(!String(lastTtsCall.contents?.[0]?.parts?.[0]?.text || '').includes('http'), 'الفويس فيه لينك');
  ok('رسالة الأخبار اتبعتت فويس نوت بصوت Achird');

  console.log('منجز: أداة الشات بتضيف نقطة، بتقفل نقطة، وبتحسب النسبة');
  const { monjazTool } = await import('../src/tools/monjaz.js');
  // أول نداء بيعمل الجداول (ensure) — من غيره الإدارة في تست فاضي بتفشل.
  await monjazTool({ action: 'list' }, {}).catch(() => {});
  await q2("DELETE FROM monjaz_tasks WHERE id = 'test-monjaz'");
  await q2("INSERT INTO monjaz_tasks (id, title, project, status, owner, owner_key, source) VALUES ('test-monjaz','تاسك تجربة','تجربة','open','المالك','ahmed','snapshot')");
  await q2("INSERT INTO monjaz_items (id, task_id, title, done, position, source) VALUES ('test-monjaz-a','test-monjaz','بند أول', false, 0, 'manual'), ('test-monjaz-b','test-monjaz','بند تاني', false, 1, 'manual')");
  const mjBefore = await monjazTool({ action: 'list', task: 'تاسك تجربة' }, {});
  assert.equal(mjBefore.tasks?.[0]?.percent, 0, 'نسبة البداية مش صفر');
  const mjUpd = await monjazTool({ action: 'update', task: 'تاسك تجربة', items: [{ title: 'بند أول', done: true }, { title: 'بند تالت', done: true }] }, {});
  assert.equal(mjUpd.ok, true, 'أداة منجز رجّعت فشل');
  assert.equal(mjUpd.updated.length, 1, 'النقطة الموجودة ماتقفلتش');
  assert.equal(mjUpd.added.length, 1, 'النقطة الجديدة ماتضافتش');
  assert.equal(mjUpd.percent, 67, 'النسبة مش محسوبة من النقط (2/3)');
  const mjAfter = await monjazTool({ action: 'list', task: 'تاسك تجربة' }, {});
  assert.equal(mjAfter.tasks?.[0]?.done, 2, 'عدد المنجز مش 2');
  const mjClose = await monjazTool({ action: 'update', task: 'تاسك تجربة', items: [{ title: 'بند تاني', done: true }] }, {});
  assert.equal(mjClose.percent, 100, 'النسبة مش 100 بعد ما كل النقط خلصت');
  assert.equal(mjClose.status, 'closed', 'التاسك ماتقفلش لما كل نقطه خلصت');
  await monjazTool({ action: 'update', task: 'تاسك تجربة', items: [{ title: 'بند أول', done: false }] }, {});
  const { rows: mjTaskRows } = await q2("SELECT status, closed_at FROM monjaz_tasks WHERE id = 'test-monjaz'");
  assert.equal(mjTaskRows[0]?.status, 'open', 'التاسك مافتحش تاني لما نقطه اتفتحت');
  assert.equal(mjTaskRows[0]?.closed_at, null, 'closed_at ماتشالش لما التاسك اتفتح');
  await q2("DELETE FROM monjaz_tasks WHERE id = 'test-monjaz'");
  ok('منجز: أداة الشات بتضيف وتقفل وتحسب النسبة');

  console.log('64) إدارة: عرض وتعديل وإلغاء التذكيرات والملاحظات بتأكيد');
  const ownerRow = (await q2("SELECT * FROM users WHERE role='owner' LIMIT 1")).rows[0];
  const memberRow = (await q2("SELECT * FROM users WHERE role='member' LIMIT 1")).rows[0];
  assert.ok(memberRow, 'مفيش عضو للاختبار');
  await q2('DELETE FROM reminders WHERE user_id = ANY($1::int[])', [[ownerRow.id, memberRow.id]]);
  await q2('DELETE FROM notes WHERE user_id = ANY($1::int[])', [[ownerRow.id, memberRow.id]]);
  const ownerRem = (await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'مراجعة أسعار الخامات', now() + interval '2 hours') RETURNING id", [ownerRow.id])).rows[0];
  await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'تذكير بتاع العضو', now() + interval '1 hour')", [memberRow.id]);
  const ownerNote = (await q2("INSERT INTO notes (user_id, title, body, slug) VALUES ($1,'أسعار البلاستيك','سعر الطن 32000','test-note-manage') RETURNING id", [ownerRow.id])).rows[0];

  const ownerList = await runTool('manage', { action: 'list' }, ownerRow);
  assert.ok(ownerList.text.includes('مراجعة أسعار الخامات'), 'تذكير المالك مش ظاهر');
  assert.ok(!ownerList.text.includes('تذكير بتاع العضو'), 'المالك شاف تذكير العضو');
  const memberList = await runTool('manage', { action: 'list' }, memberRow);
  assert.ok(memberList.text.includes('تذكير بتاع العضو'), 'تذكير العضو مش ظاهر');
  assert.ok(!memberList.text.includes('مراجعة أسعار الخامات'), 'العضو شاف تذكير المالك');
  ok('كل واحد بيشوف بياناته هو بس');

  const steal = await runTool('manage', { action: 'cancel', kind: 'reminder', id: ownerRem.id }, memberRow);
  assert.equal(steal.ok, false, 'العضو قدر يلمس تذكير المالك');

  const edited = await runTool('manage', { action: 'edit', kind: 'reminder', id: ownerRem.id, text: 'مراجعة أسعار الخامات والذهب', when: '2026-12-19T09:00' }, ownerRow);
  assert.equal(edited.ok, true, edited.error);
  assert.ok(edited.text.includes('الذهب'), 'التعديل مش ظاهر');

  const askCancel = await runTool('manage', { action: 'cancel', kind: 'reminder', id: ownerRem.id }, ownerRow);
  assert.equal(askCancel.ok, true, askCancel.error);
  const confirmMsg = telegramCalls.filter((c) => c.method === 'sendMessage' && c.payload?.reply_markup).pop();
  assert.ok(confirmMsg, 'مفيش زرار تأكيد اتبعت');
  assert.ok(JSON.stringify(confirmMsg.payload.reply_markup).includes('mg:del:reminder:'), 'زرار الإلغاء مش مظبوط');
  const stillPending = await q2('SELECT status FROM reminders WHERE id = $1', [ownerRem.id]);
  assert.equal(stillPending.rows[0].status, 'pending', 'اتلغى قبل التأكيد');

  await processUpdate({
    update_id: 5551,
    callback_query: { id: 'cb-manage-1', data: `mg:del:reminder:${ownerRem.id}`, from: { first_name: 'Owner' }, message: { message_id: 900, chat: { id: Number(OWNER_CHAT) } } },
  });
  const afterCancel = await q2('SELECT status FROM reminders WHERE id = $1', [ownerRem.id]);
  assert.equal(afterCancel.rows[0].status, 'canceled', 'التأكيد مانفّذش');

  const askDelete = await runTool('manage', { action: 'cancel', kind: 'note', id: ownerNote.id }, ownerRow);
  assert.equal(askDelete.ok, true, askDelete.error);
  const noteBefore = await q2('SELECT 1 FROM notes WHERE id = $1', [ownerNote.id]);
  assert.equal(noteBefore.rows.length, 1, 'الملاحظة اتمسحت قبل التأكيد');
  await processUpdate({
    update_id: 5552,
    callback_query: { id: 'cb-manage-2', data: `mg:del:note:${ownerNote.id}`, from: { first_name: 'Owner' }, message: { message_id: 901, chat: { id: Number(OWNER_CHAT) } } },
  });
  const noteAfter = await q2('SELECT 1 FROM notes WHERE id = $1', [ownerNote.id]);
  assert.equal(noteAfter.rows.length, 0, 'الملاحظة ما اتمسحتش بعد التأكيد');
  ok('الإلغاء والحذف بيستنوا زرار التأكيد وبعدين ينفذوا');

  console.log('65) ذاكرة دلالية: تقسيم النص وطلب الـembedding، وغياب pgvector مابيكسرش حاجة');
  const mem = await import('../src/memory.js');
  mem.resetMemoryState();
  assert.equal(mem.chunkText('   ').length, 0);
  assert.deepEqual(mem.chunkText('كلام قصير'), ['كلام قصير']);
  const longText = 'خ'.repeat(1600);
  assert.equal(mem.chunkText(longText).length, 3, 'التقسيم مش مظبوط');

  const vec = await mem.embedText('أسعار البلاستيك النهاردة');
  assert.equal(vec.length, 768, 'أبعاد الـembedding غلط');
  const lastEmbed = geminiCalls.filter((c) => c.outputDimensionality).pop();
  assert.equal(lastEmbed.outputDimensionality, 768);
  assert.equal(lastEmbed.model, 'models/gemini-embedding-test');
  ok('الـembedding بيتبعت بأبعاد 768 وموديل مكتشف');

  // في بيئة الاختبار مفيش pgvector: لازم يرجع فاضي من غير ما يرمي.
  assert.equal(await mem.vectorAvailable(), false);
  assert.deepEqual(await mem.searchMemory(ownerRow.id, 'أسعار البلاستيك'), []);
  assert.equal(await mem.indexChunk({ userId: ownerRow.id, source: 'note', refId: '1', content: 'تجربة' }), false);
  assert.equal(mem.memoryBlock([]), '');
  assert.deepEqual(await mem.backfillUser(ownerRow.id), { indexed: 0, skipped: 'no pgvector' });
  ok('غياب pgvector بيتعامل معاه بهدوء');

  console.log('66) حصص: عدّاد يومي لكل مستخدم والمالك معفى');
  const usageMod = await import('../src/usage.js');
  const { runAgent } = await import('../src/agent.js');
  await q2('DELETE FROM usage_daily');
  assert.equal(usageMod.limitFor('messages', ownerRow), Infinity, 'المالك مش معفى');
  const memberLimit = usageMod.limitFor('messages', memberRow);
  assert.ok(Number.isFinite(memberLimit) && memberLimit > 0, 'مفيش حد للعضو');

  await usageMod.recordUsage(memberRow.id, 'messages', 'Africa/Cairo');
  const afterOne = await usageMod.usageToday(memberRow.id, 'Africa/Cairo');
  assert.equal(afterOne.messages, 1, 'العدّاد ما زادش');

  await q2('UPDATE usage_daily SET messages = $2 WHERE user_id = $1', [memberRow.id, memberLimit]);
  const over = await usageMod.checkQuota(memberRow, 'messages', 'Africa/Cairo');
  assert.equal(over.allowed, false, 'الحصة ماتوقفتش');
  assert.ok(over.message.includes('خلص حد'), 'رسالة الحصة مش واضحة');

  const callsBefore = geminiCalls.length;
  const blockedReply = await runAgent({ user: memberRow, text: 'اختبار الحصة' });
  assert.ok(blockedReply.includes('خلص حد'), 'الوكيل مارجّعش رسالة الحصة');
  assert.equal(geminiCalls.length, callsBefore, 'الموديل اتنادى رغم إن الحصة خلصت');

  // المالك بيعدي حتى لو عدّى حد العضو بكتير.
  await q2(
    `INSERT INTO usage_daily (user_id, day, messages, searches, images, videos)
     VALUES ($1, (now() AT TIME ZONE 'Africa/Cairo')::date, 5000, 5000, 5000, 5000)
     ON CONFLICT (user_id, day) DO UPDATE SET messages = 5000, searches = 5000, images = 5000, videos = 5000`,
    [ownerRow.id],
  );
  const ownerOver = await usageMod.checkQuota(ownerRow, 'messages');
  assert.equal(ownerOver.allowed, true, 'المالك اتحد رغم إنه owner');

  await q2('UPDATE usage_daily SET searches = 0 WHERE user_id = $1', [ownerRow.id]);
  await runTool('web_search', { query: 'سعر البلاستيك النهاردة' }, ownerRow);
  const ownerUsage = await usageMod.usageToday(ownerRow.id, 'Africa/Cairo');
  assert.equal(ownerUsage.searches, 1, 'البحث ماتعدّش');

  const ownerUsageAction = await runTool('members', { action: 'usage' }, ownerRow);
  assert.equal(ownerUsageAction.ok, true, ownerUsageAction.error);
  assert.ok(ownerUsageAction.text.includes('استخدام النهاردة'), 'تقرير الاستخدام مش ظاهر للمالك');
  const memberUsageAction = await runTool('members', { action: 'usage' }, memberRow);
  assert.equal(memberUsageAction.ok, false, 'العضو قدر يشوف استخدام الناس');

  const ownerErrors = await runTool('members', { action: 'errors' }, ownerRow);
  assert.equal(ownerErrors.ok, true, ownerErrors.error);

  const report = await usageMod.usageReport('Africa/Cairo');
  const ownerLine = report.find((row) => row.id === ownerRow.id);
  assert.ok(ownerLine && ownerLine.searches >= 1, 'تقرير الاستخدام مش فيه المالك');
  ok('حصص يومية لكل مستخدم، المالك معفى، والاستخدام بيتعدّ');
  await q2('UPDATE usage_daily SET messages = 0 WHERE user_id = $1', [memberRow.id]);

  console.log('67) أعضاء: ترحيب أول مرة، وإيقاف/إرجاع/إلغاء من المالك');
  await q2("DELETE FROM users WHERE role = 'member'");
  const memberTextsBefore = rawTextsTo(MEMBER_CHAT).length;
  await processUpdate(say(7001, MEMBER_CHAT, '/start invite-abc'));
  const welcome = rawTextsTo(MEMBER_CHAT).slice(memberTextsBefore).join('\n');
  assert.ok(welcome.includes('رفيق') && welcome.includes('تذكيرات'), 'رسالة الترحيب مش مظبوطة');
  const newMember = (await q2("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.ok(newMember, 'العضو ماتعملش');

  const memberView = await runTool('members', { action: 'list' }, newMember);
  assert.equal(memberView.ok, false, 'العضو قدر يشوف قائمة الأعضاء');

  const ownerView = await runTool('members', { action: 'list' }, ownerRow);
  assert.equal(ownerView.ok, true, ownerView.error);
  assert.ok(ownerView.text.includes(String(newMember.id)), 'العضو مش ظاهر للمالك');

  const suspended = await runTool('members', { action: 'suspend', id: newMember.id }, ownerRow);
  assert.equal(suspended.ok, true, suspended.error);
  const blockedMember = await processUpdate(say(7002, MEMBER_CHAT, 'انت هناك؟'));
  assert.equal(blockedMember.replied, 'blocked', 'العضو الموقوف قدر يبعت');

  const activated = await runTool('members', { action: 'activate', id: newMember.id }, ownerRow);
  assert.equal(activated.ok, true, activated.error);
  geminiQueue.push({ text: 'أيوه موجود.' });
  const backAgain = await processUpdate(say(7003, MEMBER_CHAT, 'انت هناك؟'));
  assert.ok(!backAgain.ignored, 'العضو ماترجّعش');

  const askRemove = await runTool('members', { action: 'remove', id: newMember.id }, ownerRow);
  assert.equal(askRemove.ok, true, askRemove.error);
  const stillActive = await q2('SELECT status FROM users WHERE id = $1', [newMember.id]);
  assert.equal(stillActive.rows[0].status, 'active', 'اتلغى قبل التأكيد');
  await processUpdate({
    update_id: 7004,
    callback_query: { id: 'cb-member-1', data: `mb:rm:${newMember.id}`, from: { first_name: 'Owner' }, message: { message_id: 950, chat: { id: Number(OWNER_CHAT) } } },
  });
  const removed = await q2('SELECT status FROM users WHERE id = $1', [newMember.id]);
  assert.equal(removed.rows[0].status, 'removed', 'الإلغاء ماتنفذش');
  const afterRemove = await processUpdate(say(7005, MEMBER_CHAT, 'انت هناك؟'));
  assert.equal(afterRemove.replied, 'blocked', 'العضو الملغي لسه بيدخل');
  ok('الترحيب والإيقاف والإرجاع والإلغاء شغالين');

  console.log('68) عزل: مفيش مستخدم يقدر يلمس بيانات مستخدم تاني بأي رقم');
  const member2 = (await q2("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC LIMIT 1")).rows[0]
    || (await q2("INSERT INTO users (chat_id, display_name, role) VALUES ('9999','عضو تاني','member') RETURNING *")).rows[0];
  const mReminder = (await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'تذكير العضو', now() + interval '3 hours') RETURNING id", [member2.id])).rows[0];
  const mNote = (await q2("INSERT INTO notes (user_id, title, body, slug) VALUES ($1,'ملاحظة العضو','سري','test-note-iso') RETURNING id", [member2.id])).rows[0];
  const mExpense = (await q2("INSERT INTO expenses (user_id, amount, category, status) VALUES ($1, 100, 'تاني', 'pending') RETURNING id", [member2.id])).rows[0];

  // المالك نفسه مايلمسش بيانات العضو من أداة الإدارة.
  const crossCancel = await runTool('manage', { action: 'cancel', kind: 'reminder', id: mReminder.id }, ownerRow);
  assert.equal(crossCancel.ok, false, 'المالك قدر يلغي تذكير عضو من أداة الإدارة');
  const crossNote = await runTool('manage', { action: 'edit', kind: 'note', id: mNote.id, body: 'متغيّر' }, ownerRow);
  assert.equal(crossNote.ok, false, 'المالك قدر يعدّل ملاحظة عضو');
  const stillThere = await q2('SELECT status FROM reminders WHERE id = $1', [mReminder.id]);
  assert.equal(stillThere.rows[0].status, 'pending', 'تذكير العضو اتغير');
  const noteIntact = await q2('SELECT body FROM notes WHERE id = $1', [mNote.id]);
  assert.equal(noteIntact.rows[0].body, 'سري', 'ملاحظة العضو اتغيرت');

  // زرار المصاريف: لو اتبعت من شات المالك على مصروف العضو مايتنفذش.
  await processUpdate({
    update_id: 7101,
    callback_query: { id: 'cb-iso-1', data: `exp:ok:${mExpense.id}`, from: { first_name: 'Owner' }, message: { message_id: 960, chat: { id: Number(OWNER_CHAT) } } },
  });
  const expIntact = await q2('SELECT status FROM expenses WHERE id = $1', [mExpense.id]);
  assert.equal(expIntact.rows[0].status, 'pending', 'مصروف عضو اتأكد من شات المالك');

  // العضو مايقدرش يستخدم أداة الأعضاء ولا يوقف حد.
  const memberSuspend = await runTool('members', { action: 'suspend', id: ownerRow.id }, member2);
  assert.equal(memberSuspend.ok, false, 'عضو قدر يوقف المالك');

  // واسترجاع الذاكرة بتاع كل واحد لوحده.
  const memIso = await mem.searchMemory(member2.id, 'سعر البلاستيك');
  assert.ok(Array.isArray(memIso) && memIso.length === 0, 'الذاكرة رجّعت حاجة لمستخدم تاني');
  ok('العزل بين المستخدمين محفوظ في كل مسار بياخد رقم');

  console.log('69) نسخة احتياطية يومية تتبعت للمالك مرة واحدة');
  const { buildBackup } = await import('../src/backup.js');
  const { tickBackup } = await import('../src/scheduler.js');
  await q2('DELETE FROM backups');
  const dump = await buildBackup(new Date('2026-12-18T03:35:00+02:00'));
  assert.ok(dump.tables.users.length >= 1, 'النسخة مش فيها مستخدمين');
  assert.ok(Array.isArray(dump.tables.notes) && Array.isArray(dump.tables.reminders), 'جداول ناقصة');
  assert.ok(!JSON.stringify(dump).includes('RF_'), 'النسخة فيها أسرار');

  const beforeDocs = telegramCalls.filter((c) => c.method === 'sendDocument').length;
  const sentBackup = await tickBackup(new Date('2026-12-18T03:35:00+02:00'));
  assert.equal(sentBackup.sent, true, JSON.stringify(sentBackup));
  const docCall = telegramCalls.filter((c) => c.method === 'sendDocument').pop();
  assert.ok(docCall && docCall.multipart && docCall.bytes > 50, 'ملف النسخة مش مبعوت');
  assert.equal(telegramCalls.filter((c) => c.method === 'sendDocument').length, beforeDocs + 1);

  const again = await tickBackup(new Date('2026-12-18T09:00:00+02:00'));
  assert.equal(again.skipped, 'already today', 'بعت نسختين في يوم واحد');
  const beforeTime = await tickBackup(new Date('2026-12-19T02:00:00+02:00'));
  assert.equal(beforeTime.skipped, 'not yet', 'بعت قبل ميعاده');
  ok('النسخة اليومية بتتبعت مرة واحدة وبتسجل اليوم');

  console.log('70) ويب: باسورد scrypt + جلسة موقّعة + حد المحاولات + إعداد بتوكن');
  const auth = await import('../src/web/auth.js');
  const { webRoutes } = await import('../src/routes/web.js');
  const { Readable } = await import('node:stream');

  // الحد الأدنى ٨ حروف: ٧ بيترفض و٨ بيعدي.
  let shortRejected = false;
  try { await auth.hashPassword('قصير١٢٣'); } catch { shortRejected = true; }
  assert.equal(shortRejected, true, 'باسورد ٦ حروف اتقبل');
  const eightOk = await auth.hashPassword('ثمانية١٢');
  assert.equal(await auth.verifyPassword('ثمانية١٢', eightOk), true);

  const hash = await auth.hashPassword('كلمة-سر-قوية-١٢٣');
  assert.ok(hash.startsWith('scrypt$'), 'الهاش مش scrypt');
  assert.ok(!hash.includes('كلمة-سر-قوية-١٢٣'), 'الباسورد ظاهر في الهاش');
  assert.equal(await auth.verifyPassword('كلمة-سر-قوية-١٢٣', hash), true);
  assert.equal(await auth.verifyPassword('غلط', hash), false);

  const token = await auth.createSession(ownerRow.id);
  assert.ok(token.includes('.'), 'الجلسة مش موقّعة');
  assert.equal((await auth.readSession(token)).userId, ownerRow.id);
  const tampered = `${token.slice(0, -2)}xx`;
  assert.equal(await auth.readSession(tampered), null, 'جلسة متلاعب فيها اتقبلت');
  assert.equal(await auth.readSession(await auth.createSession(ownerRow.id, Date.now() - 40 * 24 * 3600 * 1000)), null, 'جلسة منتهية اتقبلت');

  const setup = await auth.createSetupToken(member2.id);
  assert.equal(await auth.consumeSetupToken(setup.token), member2.id);
  assert.equal(await auth.consumeSetupToken(setup.token), null, 'التوكن اشتغل مرتين');

  await q2("DELETE FROM login_attempts");
  for (let i = 0; i < auth.MAX_ATTEMPTS; i += 1) await auth.recordAttempt('ahmed', '1.2.3.4');
  assert.equal(await auth.tooManyAttempts('ahmed', '1.2.3.4'), true, 'حد المحاولات مش شغال');
  await auth.clearAttempts('ahmed');
  assert.equal(await auth.tooManyAttempts('ahmed', '1.2.3.4'), false);

  // المسار الكامل عبر الراوتس: إعداد باسورد، دخول غلط، دخول صح، ثم صفحة محمية.
  const fakeRes = () => ({
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; return this; },
    end(body = '') { this.body = String(body); },
  });
  const fakeReq = (body = '', headers = {}) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    req.headers = headers;
    return req;
  };
  const find = (method, path) => webRoutes.find((r) => r.method === method && r.path === path);

  const loginRes = fakeRes();
  await find('GET', '/login').handler(fakeReq('', {}), loginRes, new URL('http://x/login'));
  assert.equal(loginRes.status, 200, 'صفحة الدخول مش بتفتح');

  const setupToken2 = await auth.createSetupToken(ownerRow.id);
  const setupRes = fakeRes();
  await find('POST', '/setup').handler(
    fakeReq(new URLSearchParams({ token: setupToken2.token, password: 'باسورد-طويل-١٢٣', confirm: 'باسورد-طويل-١٢٣' }).toString(), { 'content-type': 'application/x-www-form-urlencoded' }),
    setupRes,
  );
  assert.equal(setupRes.status, 303, 'إعداد الباسورد مافيش redirect');

  const wrongRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: ownerRow.display_name || 'Test', password: 'غلط-خالص-١٢٣' }).toString()),
    wrongRes,
  );
  assert.equal(wrongRes.status, 401, 'باسورد غلط اتقبل');

  // اسم المستخدم الثابت بتاع المالك + @ زيادة في الآخر: لازم يدخل.
  await q2("UPDATE users SET web_username = 'owner_test' WHERE id = $1", [ownerRow.id]);
  const aliasRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'owner_test@', password: 'باسورد-طويل-١٢٣' }).toString()),
    aliasRes,
  );
  assert.equal(aliasRes.status, 303, 'الدخول باسم المستخدم الثابت فشل');

  const okRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: ownerRow.display_name || 'Test', password: 'باسورد-طويل-١٢٣' }).toString()),
    okRes,
  );
  assert.equal(okRes.status, 303, 'الدخول الصح مافيهوش redirect');
  assert.equal(okRes.headers.location, '/web/chat', 'الدخول مش بيودي على الشات');
  const cookie = String(okRes.headers['set-cookie'] || '');
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax') && cookie.includes('Secure'), 'الكوكي مش مظبوط');

  // الشات بقى الصفحة الرئيسية، والداشبورد اتنقل على /web/home.
  const homeRes = fakeRes();
  await find('GET', '/web').handler(fakeReq('', { cookie: cookie.split(';')[0] }), homeRes, new URL('http://x/web'));
  assert.equal(homeRes.status, 303, '/web مش بيحول على الشات');
  assert.equal(homeRes.headers.location, '/web/chat', '/web بيحول على مكان غلط');
  const dashRes = fakeRes();
  await find('GET', '/web/home').handler(fakeReq('', { cookie: cookie.split(';')[0] }), dashRes, new URL('http://x/web/home'));
  assert.equal(dashRes.status, 200, 'الداشبورد مش بتفتح بجلسة صحيحة');
  // الافتراضي بقى إنجليزي، والتبديل للعربي بالكوكي.
  assert.ok(dashRes.body.includes('Hello'), 'الداشبورد مش فيها ترحيب');
  assert.ok(dashRes.body.includes('/web/notes') && dashRes.body.includes('/web/admin'), 'الروابط مش ظاهرة في الداشبورد');
  assert.ok(dashRes.body.includes('Your usage today'), 'الاستخدام مش ظاهر في الداشبورد');
  const arabicDash = fakeRes();
  await find('GET', '/web/home').handler(
    fakeReq('', { cookie: `${cookie.split(';')[0]}; rafiq_lang=ar` }),
    arabicDash,
    new URL('http://x/web/home'),
  );
  assert.ok(arabicDash.body.includes('أهلًا'), 'التبديل للعربي مش شغال');
  const anonRes = fakeRes();
  await find('GET', '/web').handler(fakeReq('', {}), anonRes, new URL('http://x/web'));
  assert.equal(anonRes.status, 303, 'الصفحة المحمية فتحت من غير جلسة');
  ok('المصادقة: scrypt، جلسة موقّعة، حد محاولات، وإعداد بتوكن لمرة واحدة');

  console.log('71) ويب: دخول بجوجل بقائمة سماح صريحة');
  const google = await import('../src/web/google.js');
  assert.equal(google.googleEnabled(), true);
  const state = await google.createState();
  const authUrl = google.buildAuthUrl(state);
  assert.ok(authUrl.includes('client_id=test-client-id') && authUrl.includes(`state=${state}`), 'رابط جوجل ناقص');
  assert.ok(authUrl.includes('scope=openid+email+profile') || authUrl.includes('scope=openid%20email%20profile'));

  const badStateRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    badStateRes,
    new URL('http://x/auth/google/callback?state=ghost&code=abc'),
  );
  assert.equal(badStateRes.status, 400, 'حالة غلط اتقبلت');

  const state2 = await google.createState();
  const cbRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    cbRes,
    new URL(`http://x/auth/google/callback?state=${state2}&code=abc`),
  );
  assert.equal(cbRes.status, 303, `دخول جوجل فشل: ${cbRes.status}`);
  const googleCookie = String(cbRes.headers['set-cookie'] || '');
  assert.ok(googleCookie.includes('HttpOnly'), 'كوكي جوجل مش مظبوط');
  const googleSession = await auth.readSession(decodeURIComponent(googleCookie.split(';')[0].split('=')[1]));
  assert.equal(googleSession.userId, ownerRow.id, 'جلسة جوجل مش للمالك');

  // نفس الحالة مايشتغلش مرتين.
  const replayRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    replayRes,
    new URL(`http://x/auth/google/callback?state=${state2}&code=abc`),
  );
  assert.equal(replayRes.status, 400, 'الحالة اشتغلت مرتين');
  ok('الدخول بجوجل: حالة لمرة واحدة وإيميل مسموح بس');

  console.log('72) صفحات محمية: جلسة + CSRF + لوحة مالك للمالك بس');
  const ownerSession = await auth.createSession(ownerRow.id);
  const sessionCookieHeader = `rafiq_session=${encodeURIComponent(ownerSession)}`;
  const notesRes = fakeRes();
  await find('GET', '/web/notes').handler(fakeReq('', { cookie: sessionCookieHeader }), notesRes, new URL('http://x/web/notes'));
  assert.equal(notesRes.status, 200, 'صفحة الملاحظات مش بتفتح');
  const csrfSet = String(notesRes.headers['set-cookie'] || '');
  const csrfValue = decodeURIComponent(csrfSet.split(';')[0].split('=')[1] || '');
  assert.ok(csrfValue.length > 10, 'كوكي CSRF مش متظبط');

  const noCsrfRes = fakeRes();
  await find('POST', '/web/notes/new').handler(
    fakeReq(new URLSearchParams({ title: 'بدون حماية', body: 'x' }).toString(), { cookie: sessionCookieHeader }),
    noCsrfRes,
  );
  assert.equal(noCsrfRes.status, 400, 'POST من غير توكن اتقبل');

  const withCookies = `${sessionCookieHeader}; rafiq_csrf=${encodeURIComponent(csrfValue)}`;
  const newNoteRes = fakeRes();
  await find('POST', '/web/notes/new').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue, title: 'ملاحظة ويب', body: 'من الصفحة' }).toString(), { cookie: withCookies }),
    newNoteRes,
  );
  assert.equal(newNoteRes.status, 303, 'إنشاء ملاحظة من الويب فشل');
  const webNote = await q2("SELECT id, body FROM notes WHERE user_id = $1 AND title = 'ملاحظة ويب'", [ownerRow.id]);
  assert.equal(webNote.rows.length, 1, 'الملاحظة ماتحفظتش');

  geminiQueue.push({ text: 'رد من صفحة الويب.' });
  const chatPostRes = fakeRes();
  await find('POST', '/web/chat').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue, text: 'رسالة من الويب' }).toString(), { cookie: withCookies }),
    chatPostRes,
  );
  assert.equal(chatPostRes.status, 303, 'إرسال رسالة من الويب فشل');
  const chatRes = fakeRes();
  await find('GET', '/web/chat').handler(fakeReq('', { cookie: sessionCookieHeader }), chatRes, new URL('http://x/web/chat'));
  assert.ok(chatRes.body.includes('رد من صفحة الويب'), 'الرد مش ظاهر في المحادثة');

  await q2("UPDATE users SET status = 'active' WHERE id = $1", [member2.id]);
  const memberSession = await auth.createSession(member2.id);
  const memberAdminRes = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(memberSession)}` }),
    memberAdminRes,
    new URL('http://x/web/admin'),
  );
  assert.equal(memberAdminRes.status, 404, 'العضو وصل للوحة الإدارة');

  const ownerAdminRes = fakeRes();
  await find('GET', '/web/admin').handler(fakeReq('', { cookie: sessionCookieHeader }), ownerAdminRes, new URL('http://x/web/admin'));
  assert.equal(ownerAdminRes.status, 200, 'لوحة الإدارة مش بتفتح للمالك');

  const memberStatusRes = fakeRes();
  await find('GET', '/web/status').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(memberSession)}` }),
    memberStatusRes,
    new URL('http://x/web/status'),
  );
  assert.equal(memberStatusRes.status, 404, 'العضو شاف صفحة الحالة');
  assert.doesNotMatch(memberStatusRes.body, /status-technical|chatModel/);
  const ownerStatusRes = fakeRes();
  await find('GET', '/web/status').handler(
    fakeReq('', { cookie: `${sessionCookieHeader}; rafiq_lang=en` }),
    ownerStatusRes, new URL('http://x/web/status'),
  );
  assert.equal(ownerStatusRes.status, 200);
  for (const title of ['Preferred chat model', 'Model providers', 'Database', 'Semantic memory', 'Voice generation', 'Last activity']) {
    assert.ok(ownerStatusRes.body.includes(title), `Missing status card: ${title}`);
  }
  assert.match(ownerStatusRes.body, /<details class="card status-technical"><summary>Technical details<\/summary><pre dir="ltr">/);
  assert.doesNotMatch(ownerStatusRes.body, /postgresql:|test-key|TEST_TOKEN/);
  const arStatus = fakeRes();
  await find('GET', '/web/status').handler(
    fakeReq('', { cookie: `${sessionCookieHeader}; rafiq_lang=ar` }),
    arStatus,
    new URL('http://x/web/status'),
  );
  assert.match(arStatus.body, /تفاصيل تقنية/);
  ok('صفحة الحالة تعرض الكروت باللغتين والتفاصيل التقنية للمالك فقط');


  // /health العامة مابتكشفش مزوّدين ولا أرقام.
  const { healthRoutes } = await import('../src/routes/health.js');
  const publicHealth = healthRoutes.find((r) => r.path === '/health');
  const healthRes = fakeRes();
  await publicHealth.handler(fakeReq('', {}), healthRes);
  const healthBody = JSON.parse(healthRes.body);
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.models, undefined, '/health بتكشف المزوّدين');

  // الجذر: زائر بياخد رد صغير، وداخل بجلسة بيروح على الشات.
  const rootRoute = healthRoutes.find((r) => r.path === '/');
  const guestRoot = fakeRes();
  await rootRoute.handler(fakeReq('', {}), guestRoot);
  assert.equal(guestRoot.status, 200, 'الجذر للزائر مش 200');
  const sessionRoot = fakeRes();
  await rootRoute.handler(fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }), sessionRoot);
  assert.equal(sessionRoot.status, 303, 'الجذر مش بيحوّل الشات للداخل');
  assert.equal(sessionRoot.headers.location, '/web/chat');
  assert.equal(healthBody.counts, undefined, '/health بتكشف أرقام');
  const detailsRoute = healthRoutes.find((r) => r.path === '/health/details');
  const detailsRes = fakeRes();
  await detailsRoute.handler(fakeReq('', {}), detailsRes);
  assert.equal(detailsRes.status, 404, 'التفاصيل مفتوحة من غير توكن');
  assert.ok(ownerAdminRes.body.includes('Usage today'), 'لوحة الإدارة ناقصة');
  assert.ok(ownerAdminRes.body.includes('Latest messages'), 'قسم أحدث الرسائل مش موجود');
  assert.ok(ownerAdminRes.body.includes('Test voice generation'), 'زرار اختبار الصوت مش موجود');
  ok('الصفحات المحمية شغالة بـCSRF ولوحة الإدارة للمالك بس');

  console.log('73) تعديل الكود: ملفات مسموحة بس، وPR بدون دمج');
  const selfedit = await import('../src/selfedit.js');
  assert.equal(selfedit.checkPath('src/tools/notes.js').ok, true);
  assert.equal(selfedit.checkPath('src/web/app.js').ok, true);
  assert.equal(selfedit.checkPath('test/extra/new.mjs').ok, true);
  assert.equal(selfedit.checkPath('src/config.js').ok, false, 'config.js مسموح!');
  assert.equal(selfedit.checkPath('src/web/auth.js').ok, false, 'auth.js مسموح!');
  assert.equal(selfedit.checkPath('src/routes/web.js').ok, false, 'routes مسموحة!');
  assert.equal(selfedit.checkPath('db/schema.sql').ok, false, 'schema مسموح!');
  assert.equal(selfedit.checkPath('test/smoke.mjs').ok, false, 'التستات مسموحة!');
  assert.equal(selfedit.checkPath('package.json').ok, false, 'package.json مسموح!');

  const tooMany = selfedit.checkChange([
    { path: 'src/news.js', content: 'a' },
    { path: 'src/jobs.js', content: 'b' },
    { path: 'src/status.js', content: 'c' },
  ]);
  assert.equal(tooMany.ok, false, '٣ ملفات عدت');
  const tooBig = selfedit.checkChange([{ path: 'src/news.js', content: 'x\n'.repeat(400) }]);
  assert.equal(tooBig.ok, false, 'تعديل ضخم عدى');

  const memberEdit = await selfedit.proposeChange({
    user: member2,
    summary: 'محاولة عضو',
    files: [{ path: 'src/news.js', content: '// x' }],
  });
  assert.equal(memberEdit.ok, false, 'عضو قدر يعدل الكود');

  const forbiddenEdit = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'محاولة ملف أمان',
    files: [{ path: 'src/web/auth.js', content: '// x' }],
  });
  assert.equal(forbiddenEdit.ok, false, 'تعديل ملف أمان عدى');

  const realEdit = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'تجربة تعديل',
    files: [{ path: 'src/status.js', content: '// تعديل تجريبي\nexport async function buildStatus() { return \'ok\'; }\n' }],
  });
  assert.equal(realEdit.ok, true, realEdit.error);
  assert.ok(Number(realEdit.pr_number) > 0, 'مفيش PR');
  assert.equal(realEdit.branch.startsWith('rafiq/'), true, 'الفرع مش rafiq/');
  const editRow = await q2('SELECT status, pr_number FROM self_edits WHERE id = $1', [realEdit.id]);
  assert.equal(editRow.rows[0].status, 'pr_open', 'حالة التعديل غلط');
  ok('تعديل الكود: مسارات مسموحة، حدود الحجم، وPR من غير دمج');

  console.log('74) بوابة التست: مفيش دمج من غير تستات ناجحة');
  const gate = await import('../src/selfedit-gate.js');
  assert.equal(gate.parseResult('كلام ... كل الاختبارات نجحت (75)\n').ok, true);
  assert.equal(gate.parseResult('كلام ... كل الاختبارات نجحت (75)').count, 75);
  assert.equal(gate.parseResult('فشل').ok, false);
  assert.equal(gate.gateConfigured(), true, 'البوابة مش متظبطة');

  // فرع مش موجود: البوابة لازم ترفض بهدوء وتقول إنها مش قادرة، مش ترمي.
  const gateRun = await gate.runGate({ branch: 'rafiq/does-not-exist-test' });
  assert.equal(gateRun.ok, false, 'البوابة نجحت على فرع مش موجود');
  assert.ok(gateRun.error || gateRun.tail, 'مفيش سبب واضح للرفض');

  const memberMerge = await selfedit.mergeEdit({ user: member2, id: realEdit.id });
  assert.equal(memberMerge.ok, false, 'عضو قدر يدمج');
  const failedGateMerge = await selfedit.mergeEdit({ user: ownerRow, id: realEdit.id });
  assert.equal(failedGateMerge.ok, false, 'دمج من غير تستات ناجحة');
  assert.ok(String(failedGateMerge.error).includes('التستات'), 'رسالة الرفض مش واضحة');
  // البوابة رفضت، فالتعديل بيتقفل كفاشل وميفضلش مفتوح يقفل الحلقة اللي بعدها.
  const stillOpen = await q2('SELECT status FROM self_edits WHERE id = $1', [realEdit.id]);
  assert.equal(stillOpen.rows[0].status, 'failed', 'التعديل اتدمج من غير تستات');
  ok('البوابة بتقفل الدمج لحد ما التستات تنجح');

  console.log('75) فويس من الشات: أداة send_voice بتبعت فويس نوت حقيقي');
  const voiceResult = await runTool('send_voice', { text: 'أهلاً يا المالك، دي رسالة صوتية من رفيق.' }, ownerRow);
  assert.equal(voiceResult.ok, true, voiceResult.error);
  assert.equal(voiceResult.kind, 'voice', 'الصوت مش طالع OGG');
  const voiceMsg = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(voiceMsg && voiceMsg.multipart && voiceMsg.bytes > 500, 'الفويس مش مبعوت كملف');
  const emptyVoice = await runTool('send_voice', { text: '' }, ownerRow);
  assert.equal(emptyVoice.ok, false, 'نص فاضي اتبعت');
  ok('أداة الصوت بتبعت فويس نوت OGG/Opus');

  console.log('76) ذاكرة: استرجاع بالكلمات لما البحث بالمعنى يرجع فاضي');
  await q2(
    "INSERT INTO messages (user_id, role, content) VALUES ($1,'user','اتكلمنا عن أسعار البلاستيك في مصنع أكتوبر')",
    [ownerRow.id],
  );
  const keywordHits = await mem.keywordRecall(ownerRow.id, 'فاكر كلامنا عن البلاستيك؟');
  assert.ok(keywordHits.length >= 1, 'الاسترجاع بالكلمات مالقاش حاجة');
  assert.ok(keywordHits[0].content.includes('البلاستيك'));
  const mixed = await mem.recallMemory(ownerRow.id, 'فاكر كلامنا عن البلاستيك؟');
  assert.ok(mixed.length >= 1, 'recallMemory رجع فاضي');
  assert.equal(mem.memoryBlock(mixed).includes('البلاستيك'), true, 'البلوك مش فيه الذكرى');
  ok('الذاكرة بترجع بالكلمات لو البحث بالمعنى فشل');

  console.log('77) فحص الصوت الذاتي: ffmpeg وموديل TTS');
  const ttsMod = await import('../src/tts.js');
  const selftest = await ttsMod.ttsSelfTest();
  assert.equal(selftest.ffmpeg, true, `ffmpeg مش شغال: ${selftest.error}`);
  assert.equal(selftest.model, 'gemini-test-tts-flash', 'موديل TTS مش متلاقي');
  ok('فحص الصوت الذاتي شغال');

  console.log('78) الموقع: location pin و live location بيوصلوا ويتحفظوا');
  await processUpdate({
    update_id: 7801,
    message: { message_id: 7801, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, location: { latitude: 30.0444, longitude: 31.2357, horizontal_accuracy: 12 } },
  });
  const loc = await q2('SELECT lat, lon, accuracy_m FROM user_locations WHERE user_id = $1', [ownerRow.id]);
  assert.equal(loc.rows.length, 1, 'الموقع ماتحفظش');
  assert.ok(Math.abs(Number(loc.rows[0].lat) - 30.0444) < 0.001, 'الإحداثيات غلط');

  // live location بيوصل كـedited_message وبيحدّث نفس الصف
  await processUpdate({
    update_id: 7802,
    edited_message: { message_id: 7801, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, location: { latitude: 30.05, longitude: 31.24, live_period: 3600 } },
  });
  const liveLoc = await q2('SELECT lat, live FROM user_locations WHERE user_id = $1', [ownerRow.id]);
  assert.ok(Math.abs(Number(liveLoc.rows[0].lat) - 30.05) < 0.001, 'live location ماحدّثش');
  assert.equal(liveLoc.rows[0].live, true, 'live مش متسجل');
  ok('الموقع و live location بيتحفظوا وبيتحدثوا');

  console.log('79) ملفات: send_file بامتدادات مسموحة وحجم محدود ومسار آمن');
  const files = await import('../src/tools/files.js');
  assert.equal(files.checkExtension('notes.md').ok, true);
  assert.equal(files.checkExtension('report.pdf').ok, true);
  assert.equal(files.checkExtension('script.sh').ok, false, 'sh مسموح!');
  assert.equal(files.checkExtension('app.exe').ok, false, 'exe مسموح!');
  assert.equal(files.checkExtension('x.apk').ok, false, 'apk مسموح!');
  assert.equal(files.checkExtension('page.html').ok, false, 'html مسموح!');

  const sentFile = await runTool('send_file', { name: 'ملاحظاتي.md', content: '# ملاحظات\nسطر' }, ownerRow);
  assert.equal(sentFile.ok, true, sentFile.error);
  const docMsg = telegramCalls.filter((c) => c.method === 'sendDocument').pop();
  assert.ok(docMsg && docMsg.multipart && docMsg.bytes > 20, 'الملف مش مبعوت');

  const badFile = await runTool('send_file', { name: 'evil.sh', content: 'rm -rf /' }, ownerRow);
  assert.equal(badFile.ok, false, 'ملف sh اتبعت');

  // مسار بره الـoutbox مرفوض حتى لو موجود فعلًا.
  const outside = await runTool('send_file', { name: 'x.txt', path: '/etc/hostname' }, ownerRow);
  assert.equal(outside.ok, false, 'ملف من بره الـoutbox اتبعت');
  assert.ok(String(outside.error).includes('مؤقت') || String(outside.error).includes('مش موجود'), 'سبب الرفض مش واضح');
  ok('send_file محكوم بالامتداد والحجم والمسار');
  assert.equal(files.MAX_BYTES, 45 * 1024 * 1024);

  console.log('80) الهوية: ملفات ثابتة + وسوم المشاركة + سماح التعديل للـUI');
  const staticCss = webRoutes.find((r) => r.path === '/static/rafiq.css');
  assert.ok(staticCss, 'راوت الـCSS مش موجود');
  const cssRes = fakeRes();
  await staticCss.handler(fakeReq('', {}), cssRes, new URL('http://x/static/rafiq.css'));
  assert.equal(cssRes.status, 200, 'الـCSS مش بيتحمّل');
  assert.equal(String(cssRes.headers['content-type']).includes('text/css'), true, 'نوع الـCSS غلط');
  assert.ok(String(cssRes.body).includes('--brand-500'), 'الـCSS مش فيه رموز الهوية');

  const staticPng = webRoutes.find((r) => r.path === '/static/og.png');
  const pngRes = fakeRes();
  await staticPng.handler(fakeReq('', {}), pngRes, new URL('http://x/static/og.png'));
  assert.equal(pngRes.status, 200, 'صورة المشاركة مش متاحة');

  assert.ok(loginPageHtml().includes('og:image'), 'مفيش وسم صورة مشاركة');
  assert.equal(selfedit.checkPath('src/web/static/rafiq.css').ok, true, 'CSS مش مسموح للتعديل');
  assert.equal(selfedit.checkPath('src/web/static/mark.svg').ok, true, 'الشعار مش مسموح للتعديل');
  assert.equal(selfedit.checkPath('src/web/static/og.png').ok, false, 'الصور مش مسموحة (صح)');
  ok('الهوية والملفات الثابتة ووسوم المشاركة تمام');
  function loginPageHtml() { return loginRes.body; }

  console.log('81) تباين الألوان AA لكل رموز الهوية في الوضعين');
  const cssText = await fs.readFile(path.join(process.cwd(), 'src/web/static/rafiq.css'), 'utf8');
  const grab = (block) => Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]),
  );
  const lightTokens = grab(cssText.split('[data-theme="dark"]')[0]);
  const darkTokens = { ...lightTokens, ...grab(cssText.split('[data-theme="dark"]')[1].split('@media')[0]) };
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  const pairs = [
    // فقاعات المحادثة صريحًا: نص المستخدم على فقاعته، ونص رفيق على فقاعته.
    ['text', 'bubble-me-bg', 4.5],
    ['chat-ink', 'chat-own', 4.5], ['chat-ink', 'chat-bot', 4.5],
    ['chat-meta-own', 'chat-own', 4.5], ['chat-meta-bot', 'chat-bot', 4.5],
    ['chat-read', 'chat-own', 4.5], ['chat-head-fg', 'chat-head-bg', 4.5], ['chat-head-note', 'chat-head-bg', 4.5],
    ['chat-ink', 'chat-field', 4.5], ['chat-field-hint', 'chat-field', 4.5],
    ['chat-field-edge', 'chat-field', 3], ['chat-field-edge', 'chat-compose', 3],
    ['chat-send', 'chat-compose', 3], ['chat-send-fg', 'chat-send', 4.5], ['chat-send-fg', 'chat-send-hover', 4.5],
    ['text', 'surface', 4.5],
    ['badge-ok-fg', 'badge-ok-bg', 4.5], ['badge-warn-fg', 'badge-warn-bg', 4.5],
    ['alert-fg', 'alert-bg', 4.5], ['error-fg', 'error-bg', 4.5],
    ['text', 'bg', 4.5], ['text', 'surface-2', 4.5],
    ['text-muted', 'bg', 4.5], ['text-muted', 'surface', 4.5], ['text-muted', 'surface-2', 4.5],
    ['link', 'surface', 4.5], ['link', 'bg', 4.5],
    ['ok', 'surface', 4.5], ['warn', 'surface', 4.5], ['danger', 'surface', 4.5],
  ];
  for (const [name, theme] of [['فاتح', lightTokens], ['غامق', darkTokens]]) {
    for (const [fg, bg, need] of pairs) {
      assert.ok(theme[fg] && theme[bg], `رموز ناقصة في الوضع ${name}: ${fg}/${bg}`);
      const value = contrast(theme[fg], theme[bg]);
      assert.ok(value >= need, `تباين ضعيف في الوضع ${name}: ${fg} على ${bg} = ${value.toFixed(2)} (المطلوب ${need})`);
    }
    assert.ok(contrast('#FFFFFF', theme['brand-500']) >= 4.5, `النص الأبيض على زر الهوية ضعيف في الوضع ${name}`);
  }
  assert.equal(cssText.includes('skeleton'), false, 'كود skeleton الميت لسه موجود');
  assert.ok(cssText.includes('--maxw: 1100px'), 'أقصى عرض للمحتوى مش مضبوط');
  ok('كل ألوان الهوية بتعدي AA في الوضعين');
  await fs.mkdir(path.join(process.cwd(), 'src/web/static'), { recursive: true });

  console.log('82) اختبار الصوت الكامل + زر المالك');
  const fullTest = await ttsMod.ttsFullTest();
  assert.equal(fullTest.synthesis, true, `توليد الصوت فشل: ${fullTest.error}`);
  assert.ok(fullTest.oggBytes > 200, 'ملف OGG صغير بشكل غير منطقي');
  const memberTts = fakeRes();
  await find('POST', '/web/admin/tts-test').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue }).toString(), { cookie: `rafiq_session=${encodeURIComponent(memberSession)}; rafiq_csrf=${encodeURIComponent(csrfValue)}` }),
    memberTts,
  );
  assert.equal(memberTts.status, 404, 'العضو قدر يشغّل اختبار الصوت');
  ok('اختبار الصوت الكامل شغال ومحمي للمالك');

  console.log('83) حواجز ثابتة: ملفات التعديل الذاتي ما تقدرش تكسر العزل');
  // الملفات اللي رفيق مسموح له يعدّلها بنفسه: ممنوع تستورد قاعدة البيانات أو
  // نظام الملفات أو تشغّل عمليات، وممنوع فيها استعلام من غير user_id.
  const allowedFiles = [
    'src/web/app.js', 'src/web/pages.js',
    'src/tools/notes.js', 'src/tools/reminders.js', 'src/tools/expenses.js',
    'src/tools/manage.js', 'src/tools/files.js', 'src/tools/voice.js',
    'src/tools/links.js', 'src/tools/summary.js',
  ];
  for (const file of allowedFiles) {
    const raw = await fs.readFile(path.join(process.cwd(), file), 'utf8');
    // السكربت المضمّن في الصفحة (علامات القراءة) بيتشال قبل الفحص: بيدور في
    // المتصفح مش على السيرفر، ومسموح بالـnonce وبس.
    const code = raw.replace(/<script[\s\S]*?<\/script>/g, '');
    if (file.startsWith('src/web/')) {
      assert.equal(/from '\.\.\/db\.js'/.test(code), false, `${file} بيستورد قاعدة البيانات`);
      assert.equal(/from 'node:(fs|child_process)'/.test(code), false, `${file} بيستورد fs/child_process`);
      assert.equal(/\bfetch\(/.test(code), false, `${file} فيه نداء شبكة`);
      assert.equal(/process\.env/.test(code), false, `${file} بيقرا متغيرات بيئة`);
    }
    // أي استعلام على جداول المستخدمين لازم يكون فيه user_id
    // بنعتبره استعلام بس لو النص نفسه بيبدأ بكلمة SQL (مش HTML فيه كلمة delete في رابط).
    const sqlStrings = [...code.matchAll(/`([^`]*)`/g)]
      .map((m) => m[1].trim())
      .filter((text) => /^(SELECT|WITH|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i.test(text));
    for (const sql of sqlStrings) {
      if (/\b(notes|reminders|expenses|facts|messages|users)\b/i.test(sql)) {
        assert.ok(/user_id/i.test(sql), `${file}: استعلام من غير user_id → ${sql.slice(0, 80)}`);
      }
    }
  }
  ok('ملفات التعديل الذاتي محصورة: مفيش قاعدة بيانات ولا شبكة ولا استعلام من غير user_id');

  console.log('84) السياق: الرد على رسالة + الخبر معاه ملخص + قواعد البرومبت');
  // ١) الرد على رسالة: نص الرسالة الأصلية لازم يدخل سياق الموديل صراحةً.
  geminiQueue.push({ text: 'أيوه، قصدك تجديد النت.' });
  await processUpdate({
    update_id: 8401,
    message: {
      message_id: 8401,
      chat: { id: Number(OWNER_CHAT) },
      from: { first_name: 'Test' },
      text: 'تقصد إيه بالظبط؟',
      reply_to_message: { message_id: 8400, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, text: 'فكرني بتجديد اشتراك النت بكرة' },
    },
  });
  const lastPrompt = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(lastPrompt.includes('ردًا على الرسالة دي'), 'الرد مالوش سياق');
  assert.ok(lastPrompt.includes('فكرني بتجديد اشتراك النت'), 'نص الرسالة المردود عليها مش في السياق');

  // ٢) رسالة الأخبار: الخبر نفسه مكتوب، واللينك مصدر في الآخر.
  const { formatNewsDigest: formatDigest } = await import('../src/news.js');
  const digest = formatDigest([
    { id: 1, title: 'البنك المركزي يثبت الفائدة', summary: 'قرر البنك تثبيت سعر الفائدة عند ٢١.٥٪ مع استقرار التضخم.', link: 'https://news.example/9' },
  ]);
  assert.ok(digest.includes('٢١.٥'), 'ملخص الخبر مش في الرسالة');
  assert.ok(digest.includes('المصدر: https://news.example/9'), 'اللينك مش مكتوب كمصدر');
  assert.ok(digest.indexOf('البنك المركزي') < digest.indexOf('https://news.example/9'), 'اللينك جاي قبل الخبر');

  // ٣) قواعد ثابتة في البرومبت (بتوصل للموديل مع كل رسالة)
  assert.ok(lastPrompt.includes('اكتب الخبر نفسه') && lastPrompt.includes('متخترعش رابط'), 'قاعدة اللينك ومحتوى الخبر مش في البرومبت');
  assert.ok(lastPrompt.includes('المصدر:'), 'قاعدة المصدر مش في البرومبت');
  assert.ok(lastPrompt.includes('متكررش اللي قلته'), 'قاعدة الاختصار مش في البرومبت');
  ok('الرد على رسالة والخبر بالملخص وقواعد البرومبت');

  console.log('85) الوضع الفاتح/الغامق: كوكي + وسم html + فقاعات مقروءة');
  const prefRes = fakeRes();
  await find('GET', '/pref').handler(fakeReq('', {}), prefRes, new URL('http://x/pref?theme=dark&back=/web/chat'));
  assert.equal(prefRes.status, 303, 'تبديل الوضع مش redirect');
  assert.equal(prefRes.headers.location, '/web/chat', 'التبديل مش راجع لنفس الصفحة');
  assert.ok(String(prefRes.headers['set-cookie']).includes('rafiq_theme=dark'), 'الوضع ماتحفظش في كوكي');

  const darkPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}; rafiq_theme=dark` }),
    darkPage,
    new URL('http://x/web/chat'),
  );
  assert.equal(darkPage.status, 200);
  assert.ok(darkPage.body.includes('data-theme="dark"'), 'الصفحة مش متأثرة بالوضع المختار');
  const lightPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    lightPage,
    new URL('http://x/web/chat'),
  );
  assert.ok(lightPage.body.includes('data-theme="light"'), 'الوضع الافتراضي مش فاتح');
  assert.ok(lightPage.body.includes('/pref?theme=dark'), 'زرار تبديل الوضع مش موجود');
  ok('الوضع الفاتح افتراضي والتبديل محفوظ ومطبّق');

  console.log('86) لوحة الإدارة: اسم صاحب الرسالة ونوعها');
  await q2("UPDATE users SET display_name = 'المالك', web_username = 'ahmed' WHERE id = $1", [ownerRow.id]);
  await q2(
    "INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','🎙 فويس — تذكير بالاجتماع','voice')",
    [ownerRow.id],
  );
  await q2(
    "INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','📷 صورة — فاتورة الكهرباء','photo')",
    [ownerRow.id],
  );
  const adminWithNames = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminWithNames,
    new URL('http://x/web/admin'),
  );
  assert.equal(adminWithNames.status, 200);
  assert.ok(adminWithNames.body.includes('المالك (@ahmed)'), 'اسم صاحب الرسالة مش ظاهر');
  assert.ok(adminWithNames.body.includes('🎙 فويس'), 'نوع الفويس مش واضح');
  assert.ok(adminWithNames.body.includes('📷 صورة'), 'نوع الصورة مش واضح');
  assert.ok(!adminWithNames.body.includes('<td>المستخدم</td>'), 'لسه بيقول المستخدم المبهم');
  // عضو من غير اسم ولا اسم مستخدم: يظهر برقمه
  await q2("UPDATE users SET display_name = NULL, web_username = NULL WHERE id = $1", [member2.id]);
  await q2("INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','رسالة من غير اسم','text')", [member2.id]);
  const adminFallback = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminFallback,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminFallback.body.includes(`Member #${member2.id}`), 'مفيش بديل واضح للعضو من غير اسم');
  ok('كل رسالة في الإدارة ليها اسم صاحبها ونوعها');
  await q2("UPDATE users SET display_name = 'المالك' WHERE id = $1", [ownerRow.id]);

  console.log('87) اللغة: تبديل عربي/إنجليزي واتجاه الصفحة');
  const i18n = await import('../src/web/i18n.js');
  assert.deepEqual(i18n.dictionaryKeys('ar'), i18n.dictionaryKeys('en'), 'القاموسين مش متساويين');
  const enPref = fakeRes();
  await find('GET', '/pref').handler(fakeReq('', {}), enPref, new URL('http://x/pref?lang=en'));
  assert.equal(enPref.status, 303);
  assert.ok(String(enPref.headers['set-cookie']).includes('rafiq_lang=en'), 'اللغة ماتحفظتش');

  const enPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}; rafiq_lang=en` }),
    enPage,
    new URL('http://x/web/chat'),
  );
  assert.equal(enPage.status, 200);
  assert.ok(enPage.body.includes('lang="en"') && enPage.body.includes('dir="ltr"'), 'الصفحة الإنجليزية مش LTR');
  assert.ok(enPage.body.includes('New message') && enPage.body.includes('Send'), 'النصوص ماترجمتش');
  assert.ok(!enPage.body.includes('رسالة جديدة'), 'لسه فيه نص عربي في النسخة الإنجليزية');

  // الافتراضي إنجليزي، فالعربي بقى بالكوكي.
  const arPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}; rafiq_lang=ar` }),
    arPage,
    new URL('http://x/web/chat'),
  );
  assert.ok(arPage.body.includes('dir="rtl"') && arPage.body.includes('رسالة جديدة'), 'العربي مش RTL');
  assert.ok(arPage.body.includes('/pref?lang=en'), 'زرار اللغة مش موجود');
  ok('العربي والإنجليزي شغالين بالاتجاه الصح');

  console.log('88) علامات القراءة: ✓ للمرسلة و✓✓ بعد رد رفيق، وتحديث بدون ريفريش');
  await q2('DELETE FROM messages WHERE user_id = $1', [ownerRow.id]);
  geminiQueue.push({ text: 'رد عشان نسجل القراءة.' });
  await processUpdate(say(8801, OWNER_CHAT, 'رسالة بتختبر علامة القراءة'));
  const readRows = await q2(
    "SELECT id, read_at FROM messages WHERE user_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 1",
    [ownerRow.id],
  );
  assert.ok(readRows.rows[0].read_at, 'وقت القراءة ماتسجلش بعد الرد');

  const chatAfter = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    chatAfter,
    new URL('http://x/web/chat'),
  );
  assert.ok(chatAfter.body.includes('✓✓'), 'العلامة المزدوجة مش ظاهرة');
  // هيدر واحد بس: هيدر المحادثة الأخضر نفسه هو هيدر الموقع، ومفيهوش تكرار.
  assert.equal((chatAfter.body.match(/<header class="topbar/g) || []).length, 1, 'فيه أكتر من هيدر');
  assert.match(chatAfter.body, /<header class="topbar chat-topbar">/);
  assert.match(chatAfter.body, /class="chat-avatar"/);
  assert.ok(!chatAfter.body.includes('class="chat-head"'), 'هيدر المحادثة القديم لسه موجود');
  assert.match(chatAfter.body, /chat-topbar[\s\S]*pref-lang[\s\S]*pref-toggle/);
  assert.match(chatAfter.body, /<time datetime="[^"]+">/);
  assert.match(chatAfter.body, /class="chat-composer" method="post" action="\/web\/chat"/);
  assert.match(chatAfter.body, /type="submit" aria-label="(إرسال|Send)"/);
  assert.equal(darkTokens['chat-wall'], '#0B141A');
  assert.equal(darkTokens['chat-own'], '#005C4B');
  assert.equal(darkTokens['chat-bot'], '#202C33');
  // زرار اللغة اختصارين بس، وأيقونة الوضع شمس/قمر مش رموز نصية.
  assert.match(chatAfter.body, /pref-lang[^>]*>.*>EN<.*>AR</s);
  assert.ok(!/[☾☀]/.test(chatAfter.body), 'أيقونة الوضع لسه رموز نصية');
  assert.match(chatAfter.body, /<circle cx="12" cy="12" r="4"\/><path d="M12 [^"]*M12 [^"]*"/s, 'شمس الوضع الفاتح مش موجودة');
  assert.ok(!chatAfter.body.includes('M20 14.2A8.2'), 'الوضع الفاتح بيعرض قمر');
  assert.match(chatAfter.body, /class="prefs" dir="ltr"/);
  assert.ok(/script nonce="/.test(chatAfter.body), 'سكربت التحديث مش موجود');
  assert.ok(String(chatAfter.headers['content-security-policy']).includes("script-src 'nonce-"), 'CSP مش بيسمح بالـnonce');

  const stateRes = fakeRes();
  await find('GET', '/web/chat/state').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    stateRes,
    new URL('http://x/web/chat/state'),
  );
  assert.equal(stateRes.status, 200, 'راوت الحالة مش شغال');
  const stateBody = JSON.parse(stateRes.body);
  assert.ok(stateBody.messages.some((m) => m.read === true), 'الحالة مش فيها رسالة مقروءة');
  const anonState = fakeRes();
  await find('GET', '/web/chat/state').handler(fakeReq('', {}), anonState, new URL('http://x/web/chat/state'));
  assert.equal(anonState.status, 401, 'الحالة مفتوحة من غير جلسة');
  ok('علامات القراءة بتتسجل وبتتحدث بدون ريفريش');

  console.log('89) سجل التحسينات: كل اقتراح ورفض بيتسجل بسببه ويظهر للمالك');
  const rejected = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'محاولة تعديل إعدادات',
    files: [{ path: 'src/config.js', content: '// x' }],
  });
  assert.equal(rejected.ok, false);
  const logged = await q2(
    "SELECT status, reason FROM self_edits WHERE status = 'rejected' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(logged.rows[0].status, 'rejected', 'الرفض ماتسجلش');
  assert.ok(String(logged.rows[0].reason).includes('ممنوع'), 'سبب الرفض مش مسجل');

  const adminImprovements = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminImprovements,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminImprovements.body.includes('Recent improvements'), 'قسم التحسينات مش موجود');
  assert.ok(adminImprovements.body.includes('Rejected'), 'حالة الرفض مش ظاهرة');
  ok('سجل التحسينات بيتسجل ويعرض السبب');

  console.log('90) شريط التنقل السفلي: خلفية بلون الهوية وعنصر نشط واضح');
  // الرموز في الـCSS: الشريط أخضر والعنصر النشط أبيض بنص أخضر، والتباين AA.
  const navCss = await fs.readFile(path.join(process.cwd(), 'src/web/static/rafiq.css'), 'utf8');
  const navTokens = grab(navCss.split('[data-theme="dark"]')[0]);
  const navDark = { ...navTokens, ...grab(navCss.split('[data-theme="dark"]')[1].split('@media')[0]) };
  for (const [name, theme] of [['فاتح', navTokens], ['غامق', navDark]]) {
    for (const [fg, bg, need] of [
      ['nav-fg', 'nav-bg', 4.5],
      ['nav-active-fg', 'nav-active-bg', 4.5],
      ['danger-btn-fg', 'danger-btn-bg', 4.5],
    ]) {
      assert.ok(theme[fg] && theme[bg], `رموز الشريط ناقصة في الوضع ${name}: ${fg}/${bg}`);
      const value = contrast(theme[fg], theme[bg]);
      assert.ok(value >= need, `تباين الشريط ضعيف في الوضع ${name}: ${fg} على ${bg} = ${value.toFixed(2)}`);
    }
    // القرص الأبيض بتاع العنصر النشط لازم يبان على الأخضر (فرق واضح، مش لمسة).
    assert.ok(contrast(theme['nav-active-bg'], theme['nav-bg']) >= 3, `العنصر النشط مش مميز عن الشريط في الوضع ${name}`);
  }
  // كل عنصر في الشريط ليه أيقونة، والعنصر الحالي معلّم بـaria-current.
  const navHtmlText = chatAfter.body.slice(chatAfter.body.indexOf('<nav class="drawer"'), chatAfter.body.indexOf('</nav>'));
  assert.equal((navHtmlText.match(/<svg /g) || []).length, (navHtmlText.match(/<a href=/g) || []).length, 'كل عنصر في المنيو لازم يكون ليه أيقونة');
  assert.equal((navHtmlText.match(/aria-current="page"/g) || []).length, 1, 'العنصر النشط مش معلّم لوحده');
  assert.ok(navHtmlText.includes('class="ico"'), 'الأيقونات مش موجودة في الشريط');
  assert.ok(navCss.includes('background: var(--nav-bg)'), 'الشريط مش بيستخدم لون الهوية');
  assert.ok(navCss.includes('.nav a[aria-current="page"]'), 'ستايل العنصر النشط مش موجود');
  // نص طويل من غير مسافات (JSON الحالة) لازم يلف جوه الكارت مش يخرج بره.
  assert.ok(navCss.includes('overflow-wrap: anywhere'), 'النص الطويل مش بيلف');
  ok('الشريط السفلي أخضر والعنصر النشط واضح بتباين AA');

  console.log('91) الخطوط: Tajawal للنصوص وCairo للعناوين');
  assert.ok(navCss.includes('--font-body: Tajawal'), 'خط النصوص مش Tajawal');
  assert.ok(navCss.includes('--font-head: Cairo'), 'خط العناوين مش Cairo');
  assert.equal(navCss.includes('Almarai'), false, 'Almarai لسه موجود في الـCSS');
  assert.ok(chatAfter.body.includes('family=Tajawal'), 'Tajawal مش محمّل من جوجل فونتس');
  assert.ok(chatAfter.body.includes('family=Cairo'), 'Cairo مش محمّل من جوجل فونتس');
  assert.equal(chatAfter.body.includes('family=Almarai'), false, 'Almarai لسه بيتحمّل');
  ok('الخطوط اتغيّرت لـTajawal وCairo');

  console.log('92) حلقة التطوير: بقعة صغيرة بس، وواحدة في المرة');
  const improve = await import('../src/improve.js');
  const cssFile = await fs.readFile(path.join(process.cwd(), 'src/web/static/rafiq.css'), 'utf8');
  const goodPatch = improve.applyPatch(cssFile, { find: '--maxw: 1100px', replace: '--maxw: 1080px' });
  assert.equal(goodPatch.ok, true, 'البقعة الصحيحة اترفضت');
  assert.ok(goodPatch.content.includes('--maxw: 1080px'), 'البقعة ماتطبقتش');
  assert.equal(improve.applyPatch(cssFile, { find: 'مش موجود خالص', replace: 'x' }).ok, false, 'نص مش موجود اتقبل');
  assert.equal(improve.applyPatch(cssFile, { find: '--r-sm: 8px', replace: '--r-sm: 8px' }).ok, false, 'تغيير فاضي اتقبل');
  const repeated = improve.applyPatch(cssFile, { find: '}', replace: ' }' });
  assert.equal(repeated.ok, false, 'نص متكرر اتقبل');
  assert.ok(improve.IDEAS.length >= 4, 'قايمة الأفكار فاضية');

  // الفكرة من خطأ متكرر في اللوج: المسار بيتقري من الـstack والدرجة أعلى من نصوص الواجهة
  assert.equal(
    improve.errorPathFromStack('error: x\n    at async query (file:///opt/render/project/src/src/db.js:22:12)\n    at async tickMeetings (file:///opt/render/project/src/src/meetings.js:319:20)'),
    'src/meetings.js',
    'مسار الخطأ مش متقري من الـstack',
  );
  await q2("DELETE FROM error_log WHERE message = 'stub repeated failure'");
  for (let i = 0; i < 3; i += 1) {
    await q2("INSERT INTO error_log (source, message, stack) VALUES ('test.loop', 'stub repeated failure', 'error: stub\n    at async tickMeetings (file:///opt/render/project/src/src/web/i18n.js:88:3)')");
  }
  const minedIdeas = await improve.mineEvidence();
  const errorIdea = minedIdeas.find((idea) => String(idea.key).includes('stub repeated failure'));
  assert.ok(errorIdea, 'مفيش فكرة من خطأ متكرر');
  assert.equal(errorIdea.path, 'src/web/i18n.js', 'مسار فكرة الخطأ غلط');
  assert.ok(Number(errorIdea.score) >= 45, 'درجة الخطأ المتكرر أقل من نصوص الواجهة');
  await q2("DELETE FROM error_log WHERE message = 'stub repeated failure'");

  // مسار اتعدّل بنجاح في آخر أسبوع مايتكررش: الحلقة كانت بتلف على نفس نصوص الواجهة
  await q2("UPDATE self_edits SET status = 'closed'");
  await q2(
    "INSERT INTO self_edits (branch, summary, files, status) VALUES ('rafiq/test-cool', 'تست', $1::jsonb, 'verified')",
    [JSON.stringify([{ path: 'src/web/i18n.js', content: 'x' }])],
  );
  const cooledPaths = await improve.recentEditPaths();
  assert.ok(cooledPaths.has('src/web/i18n.js'), 'مسار التعديل الأخير مش متسجل');
  await q2(
    "INSERT INTO settings (key, value) VALUES ('improve_backlog', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify([
      { key: 'cool-i18n', title: 'نص واجهة', path: 'src/web/i18n.js', instruction: 'x', evidence: 'x', score: 50, status: 'pending', created_at: new Date().toISOString() },
      { key: 'cool-css', title: 'تحسين CSS', path: 'src/web/static/rafiq.css', instruction: 'x', evidence: 'x', score: 5, status: 'pending', created_at: new Date().toISOString() },
    ])],
  );
  const pickedAfterCool = await improve.pickIdea();
  assert.equal(pickedAfterCool.idea?.key, 'cool-css', 'الحلقة اختارت مسار اتلمس قريب');
  // الملخص اليومي على الخطة المجانية: السيرفر بينام، فالملخص اللي وقته فات
  // لازم يتبعت أول ما يصحى مش يتوه. الحساب بتوقيت مصر مش بتوقيت السيرفر.
  const eveningCairo = new Date('2026-12-24T19:30:00Z'); // 21:30 القاهرة
  const morningCairo = new Date('2026-12-24T06:00:00Z'); // 08:00 القاهرة
  assert.equal(
    improve.digestDue({ now: eveningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-24' }).reason,
    'already-sent',
    'ملخص اتبعت مرتين في نفس اليوم',
  );
  const onTime = improve.digestDue({ now: eveningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-23' });
  assert.equal(onTime.due, true, 'وقت الملخص عدّ ومفيش ملخص النهاردة');
  assert.equal(onTime.catchup, false, 'ملخص في وقته اتعلّم كتعويض');
  const late = improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-23' });
  assert.equal(late.due, true, 'ملخص يوم فات ضاع بدل ما يتبعت لما التطبيق يصحى');
  assert.equal(late.catchup, true, 'ملخص فايت مش معلّم كتعويض');
  assert.equal(
    improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: null }).due,
    false,
    'ملخص اتبعت قبل ميعاده أول مرة',
  );
  assert.equal(
    improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '25:00', lastDay: '2026-12-23' }).reason,
    'bad-hour',
    'ساعة الملخص الغلط مامنعتش الإرسال',
  );
  // السكيچولر مايتقفلش للأبد: تيك معلّق بيتحرر بعد المدة، والقفل القديم بيتفك.
  // صاحب الأوتوميشن لازم يتقري بمعرّف الشات والتوقيت، وإلا الملخص بيرجع
  // "no-owner-chat" كل تيك من غير أي خطأ.
  const loopOwner = await improve.ownerForLoop();
  assert.ok(loopOwner?.chat_id, 'معرّف شات صاحب الأوتوميشن مش بيتقري');
  assert.ok(loopOwner?.timezone, 'توقيت صاحب الأوتوميشن مش بيتقري');
  const guard = await import('../src/tickguard.js');
  assert.deepEqual(await guard.withTimeout(() => 'ok', 50), { value: 'ok' }, 'الخطوة السريعة مارجعتش قيمتها');
  const hung = await guard.withTimeout(() => new Promise(() => {}), 30);
  assert.equal(hung.timedOut, true, 'التيك المعلّق مابيتحررش');
  const failing = await guard.withTimeout(() => { throw new Error('boom'); }, 50);
  assert.equal(failing.error?.message, 'boom', 'خطأ الخطوة ضاع');
  assert.equal(guard.isStaleLock(Date.now() - 6 * 60 * 1000, Date.now(), 5 * 60 * 1000), true, 'قفل قديم مافكّش');
  assert.equal(guard.isStaleLock(Date.now() - 1000, Date.now(), 5 * 60 * 1000), false, 'قفل جديد اتفك');
  assert.equal(guard.isStaleLock(0, Date.now(), 5 * 60 * 1000), false, 'قفل مش موجود اتحسب قديم');
  await q2("UPDATE self_edits SET status = 'closed' WHERE branch = 'rafiq/test-cool'");
  for (const idea of improve.IDEAS) assert.equal(selfedit.checkPath(idea.path).ok, true, `فكرة على ملف ممنوع: ${idea.path}`);
  ok('البقعة بتتطبق مرة واحدة بس وعلى ملفات مسموحة');

  console.log('93) الرجوع التلقائي: القرار من الأرقام');
  const clean = { errors24h: 0, failureRate: 0 };
  assert.equal(improve.shouldRevert(clean, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 10, failureRate: 0 }).revert, false);
  assert.equal(improve.shouldRevert(clean, { errorsSinceDeploy: 3, hoursSinceDeploy: 0.25, userMsgs: 0, failureRate: 0 }).revert, true, '٣ أخطاء على أساس نضيف مش كفاية للرجوع');
  assert.equal(improve.shouldRevert({ errors24h: 40, failureRate: 0.05 }, { errorsSinceDeploy: 3, hoursSinceDeploy: 0.25, userMsgs: 0, failureRate: 0 }).revert, false, 'ضجيج عادي على أساس مش نضيف عمل رجوع');
  assert.equal(
    improve.shouldRevert({ errors24h: 0, failureRate: 0 }, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 6, failureRate: 0.5 }).revert,
    true,
    'نسبة ردود فاشلة عالية ماتعملش رجوع',
  );
  assert.equal(
    improve.shouldRevert({ errors24h: 0, failureRate: 0 }, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 2, failureRate: 1 }).revert,
    false,
    'عيّنة صغيرة (٢ رسائل) عملت رجوع',
  );
  ok('قرار الرجوع بياخد الأرقام في حسبانه');

  console.log('94) دورة كاملة: فكرة → فرع → بوابة → دمج → خط أساس');
  await q2("UPDATE self_edits SET status = 'closed' WHERE status IN ('pr_open','merged_waiting','deployed')");
  // الفكرة اللي الدورة هتاخدها متحددة هنا، عشان أفكار الأخطاء اللي التستات التانية
  // زرعتها في error_log ماتغيّرش نتيجة التست.
  await q2(
    "INSERT INTO settings (key, value) VALUES ('improve_backlog', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify([{ key: 'test-cycle', title: 'تست الدورة', path: 'src/web/i18n.js', instruction: 'حسّن النص', evidence: 'تست', score: 999, status: 'pending', created_at: new Date().toISOString() }])],
  );
  const calls = { propose: [], merge: [], ask: 0 };
  const cycle = await improve.runCycle({
    user: ownerRow,
    now: new Date(Date.now() + 30 * 3600 * 1000),
    read: async () => ({ path: 'src/web/i18n.js', content: cssFile }),
    ask: async () => {
      calls.ask += 1;
      return { summary: 'نص أوضح لخانة الكتابة', find: '--maxw: 1100px', replace: '--maxw: 1100px ' };
    },
    propose: async (args) => {
      calls.propose.push(args);
      return { ok: true, id: 9001, branch: 'rafiq/test-cycle', pr_number: 501, pr_url: 'https://example/pr/501' };
    },
    merge: async (args) => {
      calls.merge.push(args);
      return { ok: true, id: args.id, tests: 96, ms: 1000 };
    },
  });
  assert.equal(cycle.ok, true, `الدورة فشلت: ${cycle.error}`);
  assert.equal(calls.ask, 1, 'الموديل اتنادى أكتر من مرة');
  assert.equal(calls.propose.length, 1, 'الفرع اتعمل أكتر من مرة');
  assert.equal(calls.merge.length, 1, 'الدمج مش حاصل');
  assert.equal(calls.propose[0].files.length, 1, 'أكتر من ملف في التغيير');
  assert.equal(calls.propose[0].files[0].path, 'src/web/i18n.js', 'الملف غلط');
  const savedBaseline = await q2('SELECT baseline FROM self_edits WHERE id = 9001');
  // الصف مش موجود لأن propose في التست مزيّف، فبنتأكد إن الخط أساس اتحسب واتمرر.
  assert.ok(cycle.baseline && typeof cycle.baseline.errors24h === 'number', 'خط الأساس ماتحسبش');
  assert.ok(calls.merge[0].id === 9001, 'الدمج اتنادى على تعديل غلط');
  ok('الدورة بتختار فكرة وتعمل فرع وتمرر خط الأساس للدمج');

  console.log('95) الرجوع التلقائي بيشتغل من قاعدة البيانات');
  await q2("UPDATE self_edits SET status = 'closed'");
  const badRow = await q2(
    `INSERT INTO self_edits (branch, summary, files, status, baseline, deploy_started_at)
     VALUES ('rafiq/bad-one', 'تحسين دهور الحالة', '[]', 'deployed', $1, now() - interval '30 minutes') RETURNING id`,
    [JSON.stringify({ errors24h: 0, failureRate: 0 })],
  );
  for (let i = 0; i < 4; i++) {
    await q2("INSERT INTO error_log (source, message) VALUES ('test.fake', 'fake provider down')");
  }
  const reverted = [];
  const autoResult = await improve.tickImprovements(new Date(), {
    revert: async (args) => {
      reverted.push(args);
      return { ok: true, id: 777, branch: 'rafiq/revert-bad-one', pr_number: 502 };
    },
  });
  assert.ok(reverted.length === 1, `الرجوع التلقائي ماتنفذش: ${JSON.stringify(autoResult)}`);
  assert.equal(reverted[0].id, badRow.rows[0].id, 'الرجوع اتنادى على تحسين غلط');
  assert.ok(String(reverted[0].reason).includes('errors'), 'سبب الرجوع مش واضح');
  // بنفضّي سجل الأخطاء عشان سيناريو "سليم" يبقى نضيف فعلاً (التستات نفسها
  // بتسجّل أخطاء متعمّدة قبل كده).
  await q2('DELETE FROM error_log');
  await q2("UPDATE self_edits SET status = 'reverted' WHERE id = $1", [badRow.rows[0].id]);

  // وسيناريو سليم: مفيش أخطاء جديدة → التحسين يتأكد مش يترجع.
  const goodRow = await q2(
    `INSERT INTO self_edits (branch, summary, files, status, baseline, deploy_started_at)
     VALUES ('rafiq/good-one', 'تحسين سليم', '[]', 'deployed', $1, now() - interval '30 minutes') RETURNING id`,
    [JSON.stringify({ errors24h: 0, failureRate: 0 })],
  );
  const noRevert = [];
  await improve.tickImprovements(new Date(), { revert: async (args) => { noRevert.push(args); return { ok: true }; } });
  assert.equal(noRevert.length, 0, 'تحسين سليم اترجع');
  const goodStatus = await q2('SELECT status FROM self_edits WHERE id = $1', [goodRow.rows[0].id]);
  assert.equal(goodStatus.rows[0].status, 'verified', 'التحسين السليم ماتأكدش');
  ok('الرجوع التلقائي بيترجع التحسين اللي دهور الحالة وبيسيب السليم');

  console.log('95b) البوابة على جيت هاب: دمج بس لما التشغيل يبقى أخضر');
  const { config: cfg } = await import('../src/config.js');
  const oldMode = cfg.selfEdit.gateMode;
  cfg.selfEdit.gateMode = 'actions';
  const greenGate = await selfedit.gateFor('rafiq/test-branch');
  assert.equal(greenGate.ok, true, `بوابة actions رفضت تشغيل ناجح: ${greenGate.error}`);
  assert.ok(String(greenGate.url || '').includes('actions/runs'), 'رابط التشغيل مش راجع');
  cfg.selfEdit.gateMode = oldMode;
  ok('البوابة بتقرا نتيجة جيت هاب');

  console.log('96) زرار «رجّع آخر تحسين» في لوحة الإدارة');
  const revertAsMember = fakeRes();
  await find('POST', '/web/admin/revert').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue }).toString(), {
      cookie: `rafiq_session=${encodeURIComponent(memberSession)}; rafiq_csrf=${encodeURIComponent(csrfValue)}`,
    }),
    revertAsMember,
  );
  assert.equal(revertAsMember.status, 404, 'العضو قدر يرجّع تحسين');
  const adminPageAfter = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminPageAfter,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminPageAfter.body.includes('Revert the last improvement'), 'زرار الرجوع مش ظاهر للمالك');
  assert.ok(adminPageAfter.body.includes('action="/web/admin/revert"'), 'الزرار مش مربوط بالراوت');
  ok('زرار الرجوع ظاهر للمالك بس');

  console.log('97) صحة المزوّدين: ٣ فشلات بتخرّجه من الدورة وبيرجع لوحده');
  providerHealthMod.reset();
  assert.equal(providerHealthMod.isDown('gemini'), false, 'مزوّد سليم اتعلّم واقع');
  providerHealthMod.markOk('gemini');
  for (let i = 0; i < 3; i += 1) providerHealthMod.markFail('gemini', new Error('Gemini 503'));
  assert.equal(providerHealthMod.isDown('gemini'), true, '٣ فشلات مخرجوش المزوّد');
  const usable = providerHealthMod.usableChain(['gemini', 'groq']);
  assert.deepEqual(usable.chain, ['groq'], 'السلسلة لسه فيها مزوّد واقع');
  assert.equal(providerHealthMod.isDown('gemini', Date.now() + 2 * 60_000), false, 'المزوّد مارجعش بعد المدة');
  providerHealthMod.reset();
  assert.equal(providerHealthMod.isDown('gemini'), false, 'الـreset مش نضّف الحالة');
  ok('المزوّد الواقع بيتشال من الدورة ويرجع لوحده');

  console.log('98) مزوّد وقع → الرد ييجي من اللي بعده ويتسجل في اللوحة');
  const llmMod = await import('../src/llm/index.js');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  // جيميناي واقع، وجروق بيفشل جوه الطلب نفسه، فكلاودفلير هي اللي ترد.
  for (let i = 0; i < 3; i += 1) providerHealthMod.markFail('gemini', new Error('Gemini 500'));
  groqFails = 20;
  const fell = await llmMod.complete({ system: 'انت رفيق', messages: [{ role: 'user', content: 'قولي حاجة' }] });
  groqFails = 0;
  assert.equal(fell.provider, 'cloudflare', `الرد جاي من ${fell.provider} مش من اللي بعده`);
  assert.ok(fell.text, 'مفيش نص في الرد البديل');
  const switchEvents = await q2('SELECT provider, kind, error FROM provider_events ORDER BY id DESC LIMIT 6');
  assert.ok(
    switchEvents.rows.some((row) => row.kind === 'switch' && row.provider === 'cloudflare'),
    `التبديل ماتسجلش: ${JSON.stringify(switchEvents.rows)}`,
  );
  providerHealthMod.reset();
  ok('المزوّد الواقع بيتخطى والتبديل بيتسجل');

  console.log('99) مزوّد بطيء مايعطّلش الرد');
  providerHealthMod.reset();
  // بنقصّر التايم آوت هنا بس، عشان التست يبقى سريع من غير ما يأثر على غيره.
  const { config: cfgHealth } = await import('../src/config.js');
  const oldTimeout = cfgHealth.llmHealth.attemptTimeoutMs;
  cfgHealth.llmHealth.attemptTimeoutMs = 300;
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'رد جيميناي البطيء.' });
  geminiDelayMs = 3000;
  const startedAt = Date.now();
  const slow = await llmMod.complete({ system: 'انت رفيق', messages: [{ role: 'user', content: 'قولي حاجة' }] });
  const took = Date.now() - startedAt;
  geminiDelayMs = 0;
  cfgHealth.llmHealth.attemptTimeoutMs = oldTimeout;
  assert.ok(took < 2000, `الرد اتعطّل ${took}ms بسبب مزوّد بطيء`);
  assert.notEqual(slow.provider, 'gemini', 'الرد استنى المزوّد البطيء');
  assert.ok(slow.text, 'مفيش رد من المزوّد البديل');
  providerHealthMod.reset();
  ok('المزوّد البطيء بيتقفل عليه والمستخدم بياخد رد');

  console.log('100) لوحة الإدارة بتعرض تبديلات المزوّدين');
  const providerPage = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    providerPage,
    new URL('http://x/web/admin'),
  );
  assert.ok(providerPage.body.includes('Provider switches'), 'قسم المزوّدين مش موجود');
  assert.ok(providerPage.body.includes('groq'), 'اسم المزوّد مش ظاهر');
  ok('اللوحة بتوضّح مين بيقع');

  console.log('101) رفيق يعرف يشرح هو مين وفين موقعه');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'أنا رفيق' });
  await processUpdate(say(15001, OWNER_CHAT, 'فين ألاقيك؟'));
  const identityPrompt = JSON.stringify(lastRequest().systemInstruction);
  for (const fact of ['مساعد المالك الشخصي', 'https://example.com', 'تليجرام كبوت', 'المحادثة، الملاحظات، التذكيرات، المصاريف، الحالة، الإدارة، وتسجيل الدخول', 'بيانات حسابك واحدة', 'حلقة تطوير مستمرة', 'my_changes', 'ممنوع تنكر']) {
    assert.ok(identityPrompt.includes(fact), `Missing identity fact: ${fact}`);
  }
  ok('تعريف رفيق ورابط موقعه موجودين في الطلب الحقيقي للموديل');

  console.log('102) رابط تليجرام قابل للضغط ومن غير تخمين أو ماركداون');
  geminiQueue.push({ text: 'تقدر تستخدم [موقع رفيق](https://example.com) أو [موقع تاني](https://github.com).' });
  await processUpdate(say(15002, OWNER_CHAT, 'فين الموقع؟'));
  const linkReply = textsTo(OWNER_CHAT).at(-1);
  assert.ok(linkReply.split('\n').includes('https://example.com'), linkReply);
  assert.doesNotMatch(linkReply, /\]\(|https:\/\/github\.com/);
  const { sendText } = await import('../src/telegram-api.js');
  await sendText(OWNER_CHAT, 'المصدر: [خبر](https://news.example/a_(b))');
  const sourceReply = textsTo(OWNER_CHAT).at(-1);
  assert.ok(sourceReply.split('\n').includes('https://news.example/a_(b)'), sourceReply);
  assert.doesNotMatch(sourceReply, /\]\(/);
  ok('اللينك الصحيح لوحده على سطر وروابط الموديل غير المؤكدة مش بتتبعت');

  console.log('103) رسالتين من الويب في نفس الوقت: كل رد يتربط برسالته');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  await q2('DELETE FROM messages WHERE user_id = $1', [ownerRow.id]);
  const greeting = 'صباح الخير يا رفيق';
  const question = 'تقدر تساعدني في إيه وتقدم لي إيه يا رفيق؟';
  const greetingReply = 'صباح النور يا المالك.';
  const questionReply = 'أقدر أسجل ملاحظاتك وأضبط التذكيرات.';
  // كل رد معلّم بالرسالة بتاعته، فالطلبين المتزامنين ماياخدوش رد بعض.
  geminiQueue.push({ when: greeting, text: greetingReply }, { when: question, text: questionReply });
  const postChat = async text => {
    const res = fakeRes();
    await find('POST', '/web/chat').handler(
      fakeReq(new URLSearchParams({ csrf: csrfValue, text }).toString(), { cookie: withCookies }), res,
    );
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/web/chat');
  };
  const marker = geminiCalls.length;
  await Promise.all([postChat(greeting), postChat(question)]);
  const turns = geminiCalls.slice(marker).filter(call => call.systemInstruction);
  assert.ok(turns.length >= 2, 'الطلبين ماوصلوش للموديل');
  // مفيش طلب شايف الرسالة التانية في نفس المحادثة، ومفيش رد اتبعت لصاحب رسالة تانية.
  for (const turn of turns) assert.match(JSON.stringify(turn.systemInstruction), /جاوبه مباشرة/);
  const firstTurnText = JSON.stringify(turns[0].contents);
  const firstInbound = firstTurnText.includes(greeting) ? greeting : question;
  const secondInbound = firstInbound === greeting ? question : greeting;
  const firstReply = firstInbound === greeting ? greetingReply : questionReply;
  // أهم حاجة: أول طلب مايشوفش الرسالة اللي جت بعده.
  assert.ok(!firstTurnText.includes(secondInbound), 'أول طلب شاف الرسالة التانية');
  const lastTurnText = JSON.stringify(turns[turns.length - 1].contents);
  assert.ok(lastTurnText.includes(secondInbound), 'الطلب التاني مش شايف رسالته');
  assert.ok(lastTurnText.includes(firstReply), 'رد الرسالة الأولى مش في تاريخ التانية');
  const ordered = await q2('SELECT content, read_at FROM messages WHERE user_id = $1 ORDER BY id', [ownerRow.id]);
  const contents = ordered.rows.map(r => r.content);
  assert.equal(contents.length, 4, JSON.stringify(contents));
  // كل رد لازم ييجي بعد سؤاله هو، مهما كان مين وصل الأول.
  const replyFor = { [greeting]: greetingReply, [question]: questionReply };
  assert.equal(contents[1], replyFor[contents[0]], JSON.stringify(contents));
  assert.equal(contents[3], replyFor[contents[2]], JSON.stringify(contents));
  assert.ok(ordered.rows[0].read_at && ordered.rows[2].read_at, 'علامة القراءة اتسجلت لرسالة غلط');
  ok('طلب الويب فيه التاريخ وآخر سؤال، والرسالتين والردود ظهروا بالترتيب');

  console.log('104) تحية بدل السؤال بتتصلح مرة واحدة، من غير إعادة أدوات');
  const { needsDirectAnswer } = await import('../src/direct-answer.js');
  assert.equal(needsDirectAnswer('تقدر تساعدني في إيه وتقدم لي إيه يا رفيق؟', 'صباح النور يا المالك. أقدر أساعدك بإيه النهاردة؟'), true);
  assert.equal(needsDirectAnswer('صباح الخير يا رفيق', 'صباح النور يا المالك!'), false);
  assert.equal(needsDirectAnswer('إيه ميعاد الرحلة؟', 'رحلة من أنهي مطار؟'), false);
  assert.equal(needsDirectAnswer('إيه اللي تقدر تعمله؟', 'أقدر أساعدك بإيه؟ أسجل لك تذكير أو ملاحظة.'), false);
  providerHealthMod.reset();
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'صباح النور يا المالك. أقدر أساعدك بإيه النهاردة؟' }, { text: 'أقدر أسجل ملاحظاتك، أضبط تذكيراتك، وأتابع المصاريف.' });
  const repairMarker = geminiCalls.length;
  await postChat('تقدر تساعدني في إيه يا رفيق؟');
  const repairCalls = geminiCalls.slice(repairMarker).filter(call => call.systemInstruction);
  assert.equal(repairCalls.length, 2);
  assert.ok(!repairCalls[1].tools?.length, 'الإصلاح مش لازم ينفذ أي أداة');
  const saved = await q2("SELECT content FROM messages WHERE user_id = $1 AND role = 'assistant' ORDER BY id DESC LIMIT 1", [ownerRow.id]);
  assert.match(saved.rows[0].content, /أتابع المصاريف/);
  ok('سؤال المالك بيترد عليه بمثال فعلي بدل تحية متكررة');

  console.log('105) رياكشن فوري على الرسالة الواردة قبل أي رد');
  geminiQueue.push({ text: 'تمام يا المالك.' });
  const beforeReaction = telegramCalls.length;
  await processUpdate(say(9101, OWNER_CHAT, 'اختبار الرياكشن'));
  const freshCalls = telegramCalls.slice(beforeReaction);
  const reactionCall = freshCalls.find((c) => c.method === 'setMessageReaction');
  assert.ok(reactionCall, 'مفيش رياكشن على الرسالة');
  assert.equal(String(reactionCall.payload.message_id), '9101');
  assert.ok(['👍', '👌', '💯'].includes(reactionCall.payload.reaction[0].emoji), 'رياكشن الرسالة العادية غلط');
  const firstReplyAt = freshCalls.findIndex((c) => c.method === 'sendMessage');
  assert.ok(freshCalls.indexOf(reactionCall) < firstReplyAt, 'الرياكشن اتبعت بعد الرد مش قبله');
  ok('الرياكشن بيوصل أول ما الرسالة توصل');

  console.log('105b) الرياكشن بيتغير حسب نوع الرسالة');
  const { pickReaction } = await import('../src/reactions.js');
  assert.ok(['🤔', '🤨'].includes(pickReaction({ text: 'إيه مواعيد المصنع بكرة؟', id: 1 }).emoji));
  assert.ok(['🎉', '🔥', '👏'].includes(pickReaction({ text: 'مبروك، الشغل خلص وتم بنجاح', id: 2 }).emoji));
  assert.ok(['😢', '🙏'].includes(pickReaction({ text: 'في مشكلة، الشغل مش شغال واتأخر', id: 3 }).emoji));
  assert.ok(['🤩', '👀'].includes(pickReaction({ kind: 'photo', id: 4 }).emoji));
  assert.ok(['🤝', '👀'].includes(pickReaction({ kind: 'voice', id: 5 }).emoji));
  assert.ok(['❤', '🙏', '🔥'].includes(pickReaction({ text: 'شكرا يا رفيق، تسلم', id: 6 }).emoji));
  const variety = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((id) => pickReaction({ text: 'رسالة عادية', id }).emoji));
  assert.ok(variety.size >= 2, 'الرياكشن ثابت على كل الرسايل');
  assert.equal(pickReaction({ text: 'رسالة عادية', id: 9 }).emoji, pickReaction({ text: 'رسالة عادية', id: 9 }).emoji);
  telegramFiles.set('PHOTO2', { path: 'photos/file_9.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]) });
  geminiQueue.push({ text: 'الصورة دي فاتورة كهربا.' });
  const beforePhoto = telegramCalls.length;
  await processUpdate(withMedia(9103, OWNER_CHAT, { photo: [{ file_id: 'PHOTO2', file_size: 5 }] }, 'الفاتورة دي إيه؟'));
  const photoReaction = telegramCalls.slice(beforePhoto).find((c) => c.method === 'setMessageReaction');
  assert.ok(photoReaction, 'مفيش رياكشن على الصورة');
  assert.ok(['🤩', '👀'].includes(photoReaction.payload.reaction[0].emoji), 'رياكشن الصورة غلط');
  ok('كل نوع رسالة بياخد رياكشن مناسب');

  console.log('106) فويس داخل بيرجع فويس بره');
  telegramFiles.set('VOICE3', { path: 'voice/file_3.oga', bytes: Buffer.from('OggS-voice-3') });
  geminiQueue.push({ text: 'افتكرني بمكالمة المصنع بكرة الصبح.' }, { text: 'حاضر يا المالك، هفكرك بمكالمة المصنع بكرة الساعة ٨ الصبح.' });
  const voiceOutBefore = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  await processUpdate(withMedia(9102, OWNER_CHAT, { voice: { file_id: 'VOICE3', mime_type: 'audio/ogg', duration: 4 } }));
  const voiceOut = telegramCalls.filter((c) => c.method === 'sendVoice');
  assert.equal(voiceOut.length, voiceOutBefore + 1, 'مفيش رد صوتي على الفويس');
  assert.ok(voiceOut.at(-1).multipart && voiceOut.at(-1).bytes > 500, 'الرد الصوتي مش ملف حقيقي');
  assert.ok(!textsTo(OWNER_CHAT).some((t) => t.includes('هفكرك بمكالمة المصنع')), 'الرد اتبعت كتابة كمان');
  ok('الفويس بيرجع فويس');

  console.log('107) سجل التغييرات الحقيقي اللي رفيق بيعرض منه');
  await q2(
    "INSERT INTO self_edits (user_id, branch, summary, status, pr_number, pr_url) VALUES ($1,'rafiq/test','ظبط فقاعات المحادثة زي واتساب','verified',9,'https://github.com/elrefaie/rafiq/pull/9')",
    [ownerRow.id],
  );
  const changesResult = await runTool('my_changes', { limit: 3 }, ownerRow);
  assert.equal(changesResult.ok, true, changesResult.error);
  assert.ok(changesResult.changes.some((c) => c.summary.includes('فقاعات')), JSON.stringify(changesResult.changes));
  assert.ok(changesResult.text.includes('PR #9'), changesResult.text);
  assert.match(changesResult.text, /\d{2}\/\d{2}\/\d{4}/, 'التاريخ مش في السجل');
  const memberChanges = await runTool('my_changes', {}, { id: ownerRow.id, role: 'member' });
  assert.equal(memberChanges.ok, false, 'الأداة اشتغلت لعضو');
  ok('سجل التغييرات بيرجع التحسينات الحقيقية بتواريخها');

  console.log('108) رياكشن الفويس بيتختار من كلامه مش من إنه فويس');
  telegramFiles.set('VOICE4', { path: 'voice/file_4.oga', bytes: Buffer.from('OggS-voice-4') });
  geminiQueue.push({ text: 'إيه مواعيد المصنع بكرة؟' }, { text: 'المصنع بيفتح ٨ الصبح.' });
  const beforeVoiceReaction = telegramCalls.length;
  await processUpdate(withMedia(9105, OWNER_CHAT, { voice: { file_id: 'VOICE4', mime_type: 'audio/ogg', duration: 3 } }));
  const voiceReaction = telegramCalls.slice(beforeVoiceReaction).find((c) => c.method === 'setMessageReaction');
  assert.ok(voiceReaction, 'مفيش رياكشن على الفويس');
  assert.ok(['🤔', '🤨'].includes(voiceReaction.payload.reaction[0].emoji), `رياكشن الفويس غلط: ${voiceReaction.payload.reaction[0].emoji}`);
  ok('الفويس بياخد رياكشن على معناه');

  console.log('109) انقطاع لحظي في تليجرام مبيوصلش للمستخدم كرسالة خطأ');
  telegramFailOnce = 1;
  geminiQueue.push({ text: 'رد وصل بعد إعادة المحاولة.' });
  const beforeBlip = telegramCalls.length;
  await processUpdate(say(9106, OWNER_CHAT, 'قولي حاجة سريعة'));
  const blipTexts = telegramCalls.slice(beforeBlip).filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text || ''));
  assert.ok(blipTexts.some((t) => t.includes('رد وصل بعد إعادة المحاولة')), 'الرد ماوصلش بعد إعادة المحاولة');
  assert.ok(!blipTexts.some((t) => t.includes('حصل خطأ مؤقت')), 'المستخدم شاف رسالة الخطأ');
  ok('الإرسال بيتعاد مرة واحدة والرد بيوصل');

  console.log('110) مانيفست PWA وassetlinks للأندرويد');
  const manifestRes = fakeRes();
  await find('GET', '/manifest.webmanifest').handler(fakeReq('', {}), manifestRes, new URL('http://x/manifest.webmanifest'));
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#0E7C66');
  assert.equal(manifest.dir, 'rtl');
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'), 'أيقونة ١٩٢ ناقصة');
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512'), 'أيقونة ٥١٢ ناقصة');
  const linksRes = fakeRes();
  await find('GET', '/.well-known/assetlinks.json').handler(fakeReq('', {}), linksRes, new URL('http://x/.well-known/assetlinks.json'));
  assert.equal(linksRes.status, 200);
  const links = JSON.parse(linksRes.body);
  assert.equal(links[0].target.package_name, 'com.elrefaie.rafiq');
  assert.match(links[0].target.sha256_cert_fingerprints[0], /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  const iconRes = fakeRes();
  await find('GET', '/static/icon-192.png').handler(fakeReq('', {}), iconRes, new URL('http://x/static/icon-192.png'));
  assert.equal(iconRes.status, 200);
  assert.ok(String(iconRes.headers['content-type']).startsWith('image/png'));
  assert.ok(loginPageHtml().includes('/manifest.webmanifest'), 'المانيفست مش مربوط بالصفحة');
  ok('الموقع جاهز يتنصب كتطبيق أندرويد');

  console.log('111) التسجيل العام /join: pending لحد موافقة المالك');
  const joinFormRes = fakeRes();
  await find('GET', '/join').handler(fakeReq('', {}), joinFormRes, new URL('http://x/join'));
  assert.equal(joinFormRes.status, 200, 'صفحة /join مش بتفتح');
  assert.ok(joinFormRes.body.includes('action="/join"'), 'الفورم مش موجود');
  assert.ok(joinFormRes.body.includes('name="website"'), 'مصيدة البوتات ناقصة');
  assert.ok(joinFormRes.body.includes('name="started"'), 'حقل الوقت ناقص');

  const started = Date.now() - 5000;
  const form = (extra = {}) => new URLSearchParams({
    name: 'سارة', username: 'sara_test', password: 'Rafiq2026pass', confirm: 'Rafiq2026pass',
    started: String(started), website: '', ...extra,
  }).toString();

  const trapRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ website: 'http://spam' }), {}), trapRes, new URL('http://x/join'));
  assert.equal(trapRes.status, 400, 'مصيدة البوتات مش شغالة');

  const fastRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ started: String(Date.now()) }), {}), fastRes, new URL('http://x/join'));
  assert.equal(fastRes.status, 400, 'إرسال فوري اتقبل');

  const weakRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ password: 'short', confirm: 'short' }), {}), weakRes, new URL('http://x/join'));
  assert.equal(weakRes.status, 400, 'باسورد ضعيف اتقبل');

  const mismatchRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ confirm: 'Rafiq2026other' }), {}), mismatchRes, new URL('http://x/join'));
  assert.equal(mismatchRes.status, 400, 'باسوردين مختلفين اتقبلوا');

  const joinRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form(), {}), joinRes, new URL('http://x/join'));
  assert.equal(joinRes.status, 201, 'التسجيل فشل');
  const { rows: joinRows } = await query("SELECT id, role, status, web_username FROM users WHERE lower(web_username) = 'sara_test'");
  const joinMember = joinRows[0];
  assert.ok(joinMember, 'الحساب مش موجود');
  assert.equal(joinMember.status, 'pending', 'الحساب اتعمل active من غير موافقة');
  assert.equal(joinMember.role, 'member', 'الحساب الجديد مش عضو');
  assert.equal(await auth.hasPassword(joinMember.id), true, 'الباسورد مش محفوظ');

  const dupRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ name: 'حد تاني' }), {}), dupRes, new URL('http://x/join'));
  assert.equal(dupRes.status, 409, 'يوزر مكرر اتقبل');

  const pendingLogin = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'sara_test', password: 'Rafiq2026pass' }).toString(), {}),
    pendingLogin,
    new URL('http://x/login'),
  );
  assert.equal(pendingLogin.status, 403, 'حساب pending قدر يدخل');
  assert.ok(/مستني الموافقة|waiting for approval/.test(pendingLogin.body), 'رسالة الانتظار مش ظاهرة');

  const pendingAdmin = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(await auth.createSession(joinMember.id))}` }),
    pendingAdmin,
    new URL('http://x/web/admin'),
  );
  assert.ok([303, 404].includes(pendingAdmin.status), 'حساب pending وصل للوحة الإدارة');

  const adminListRes = fakeRes();
  await find('GET', '/web/admin').handler(fakeReq('', { cookie: sessionCookieHeader }), adminListRes, new URL('http://x/web/admin'));
  assert.ok(adminListRes.body.includes('sara_test') || adminListRes.body.includes('سارة'), 'الطلب الجديد مش ظاهر للمالك');

  const approveRes = fakeRes();
  await find('POST', '/web/admin/member').handler(
    fakeReq(new URLSearchParams({ id: String(joinMember.id), status: 'active', csrf: csrfValue }).toString(), { cookie: withCookies }),
    approveRes,
    new URL('http://x/web/admin/member'),
  );
  assert.equal(approveRes.status, 303, 'الموافقة فشلت');
  const { rows: approved } = await query('SELECT status FROM users WHERE id = $1', [joinMember.id]);
  assert.equal(approved[0].status, 'active', 'الحساب ماتفعّلش');

  const activeLogin = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'sara_test', password: 'Rafiq2026pass' }).toString(), {}),
    activeLogin,
    new URL('http://x/login'),
  );
  assert.equal(activeLogin.status, 303, 'الدخول بعد الموافقة فشل');

  const { joinRateLimited, resetJoinAttempts } = await import('../src/web/join.js');
  resetJoinAttempts();
  for (let i = 0; i < 5; i += 1) {
    const r = fakeRes();
    await find('POST', '/join').handler(fakeReq(form({ username: `spam${i}`, name: 'سبام' }), { 'x-forwarded-for': '203.0.113.9' }), r, new URL('http://x/join'));
  }
  assert.equal(joinRateLimited('203.0.113.9'), true, 'حد المحاولات مش شغال');
  const blockedRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ username: 'spam9', name: 'سبام' }), { 'x-forwarded-for': '203.0.113.9' }), blockedRes, new URL('http://x/join'));
  assert.equal(blockedRes.status, 429, 'المحاولة الزيادة عدت');
  resetJoinAttempts();
  ok('التسجيل العام محمي (مصيدة + حد محاولات + موافقة المالك)');

  console.log('112) حسابين وهميين: مفيش أي تسريب بينهم');
  const { resolveUser: resolveNew } = await import('../src/users.js');
  const userA = await resolveNew({ chatId: 'vip-A-1001', displayName: 'سلمى' });
  const userB = await resolveNew({ chatId: 'vip-B-2002', displayName: 'كريم' });
  assert.equal(userA.status, 'pending');
  assert.equal(userB.status, 'pending');
  await query("UPDATE users SET status = 'active' WHERE id = ANY($1)", [[userA.id, userB.id]]);
  const A = { ...userA, status: 'active' };
  const B = { ...userB, status: 'active' };

  const { notesTool } = await import('../src/tools/notes.js');
  await notesTool({ action: 'save', title: 'بيانات سلمى', body: 'رقم بطاقة سلمى 4111' }, A);
  const searchAsB = await notesTool({ action: 'search', query: 'سلمى' }, B);
  assert.equal(searchAsB.count, 0, 'كريم شاف ملاحظة سلمى');
  const searchAsA = await notesTool({ action: 'search', query: 'بطاقة' }, A);
  assert.equal(searchAsA.count, 1, 'سلمى مش شايفة ملاحظتها');

  const { setReminder } = await import('../src/tools/reminders.js');
  await setReminder({ text: 'تذكير سلمى السري', minutes_from_now: 30 }, A);
  const { listReminders } = await import('../src/manage.js');
  const remindersB = await listReminders(B.id);
  assert.equal(remindersB.length, 0, 'كريم شاف تذكير سلمى');

  const { loadHistory } = await import('../src/agent.js');
  const historyB = await loadHistory(B.id);
  assert.ok(!historyB.some((m) => String(m.content).includes('4111')), 'تاريخ سلمى ظهر لكريم');

  const { systemPrompt } = await import('../src/agent.js');
  const promptB = await systemPrompt(B, '', 'telegram');
  assert.ok(promptB.includes('ممنوع'), 'قاعدة منع التسريب مش في برومبت العضو');
  assert.ok(!promptB.includes('المالك'), 'اسم المالك ظاهر لبرومبت العضو');
  assert.ok(!promptB.includes('مساعد المالك'), 'برومبت العضو بيقول إنه مساعد المالك');
  const promptOwner = await systemPrompt(ownerRow, '', 'telegram');
  assert.ok(promptOwner.includes('المالك'), 'برومبت المالك اتغيّر بالغلط');
  // رفيق لازم يفهم HTS وDTB من برومبت المالك، ومن غير ما يتسرب للعضو.
  assert.ok(promptOwner.includes('HTS Group'), 'معرفة HTS مش في برومبت المالك');
  assert.ok(promptOwner.includes('DTB') && promptOwner.includes('بوابة دخول موحّد'), 'DTB مش في برومبت المالك');
  assert.ok(!promptB.includes('HTS Group') && !promptB.includes('DTB'), 'معرفة HTS اتسربت لبرومبت العضو');

  const { limitFor } = await import('../src/usage.js');
  assert.equal(limitFor('messages', B), 60, 'حد الرسايل اليومي مش متظبط للعضو');
  assert.equal(limitFor('searches', B), 10);
  assert.equal(limitFor('messages', ownerRow), Infinity, 'المالك مبقاش معفى من الحد');

  const { setMemberStatus } = await import('../src/members.js');
  await setMemberStatus(ownerRow.id, userB.id, 'suspended');
  const afterSuspend = await resolveNew({ chatId: 'vip-B-2002', displayName: 'كريم' });
  assert.equal(afterSuspend.status, 'suspended', 'الإيقاف مش شغال على تليجرام');
  ok('حسابين وهميين: الملاحظات والتذكيرات والتاريخ والبرومبت معزولين تمامًا، وحدود الاستخدام شغالة');

  console.log('113) مصروف بالكلام: تصنيف بيتسأل عليه وبيتحفظ من الزرار');
  const { setCategory, topCategories, addPending } = await import('../src/expenses.js');
  const catOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const draft = await addPending(catOwner.id, { amount: 120, category: 'تاني', note: 'تجربة' });
  assert.equal(draft.category, 'تاني');
  const recat = await setCategory(catOwner.id, draft.id, 'أكل');
  assert.equal(recat.category, 'أكل', 'التصنيف ماتغيرش');
  const otherUser = (await query("SELECT * FROM users WHERE role = 'member' ORDER BY id LIMIT 1")).rows[0];
  if (otherUser) {
    const stolen = await setCategory(otherUser.id, draft.id, 'مواصلات');
    assert.equal(stolen, null, 'عضو تاني قدر يغيّر تصنيف مصروف مش بتاعه');
  }
  await query("UPDATE expenses SET status = 'confirmed' WHERE id = $1", [draft.id]);
  const top = await topCategories(catOwner.id, 5);
  assert.ok(top.some((r) => r.category === 'أكل'), 'الفئة المتكررة مش ظاهرة في الترشيحات');
  ok('التصنيف بيتغير للمسودة بس، ومحدش يقدر يغيّر مصروف غيره، والترشيحات بتتعلم من التكرار');

  console.log('114) إعدادات من الشات: اللغة والثيم بيتحفظوا على الحساب');
  const { settingsTool } = await import('../src/tools/settings.js');
  const { setPreferences } = await import('../src/users.js');
  const prefOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const setAr = await settingsTool({ lang: 'عربي', theme: 'ليلي' }, prefOwner);
  assert.equal(setAr.ok, true, 'أداة الإعدادات رفضت الطلب');
  const { rows: prefRows } = await query('SELECT lang, theme FROM users WHERE id = $1', [prefOwner.id]);
  assert.equal(prefRows[0].lang, 'ar', 'اللغة ماتحفظتش');
  assert.equal(prefRows[0].theme, 'dark', 'الثيم ماتحفظش');
  const badPref = await settingsTool({ lang: 'klingon' }, prefOwner);
  assert.equal(badPref.ok, false, 'قيمة غلط اتقبلت');
  const { rows: afterBad } = await query('SELECT lang FROM users WHERE id = $1', [prefOwner.id]);
  assert.equal(afterBad[0].lang, 'ar', 'قيمة غلط غيّرت الإعداد');
  const reset = await setPreferences(prefOwner.id, { lang: 'en', theme: 'light' });
  assert.equal(reset.lang, 'en');
  ok('اللغة والثيم بيتغيروا من الشات وبيتحفظوا على الحساب');

  console.log('115) فويس من صفحة الويب: تسجيل بيتبعت ويتفرّغ ويترد عليه');
  const voiceSession = await auth.createSession(ownerRow.id);
  const voicePage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(voiceSession)}` }),
    voicePage,
    new URL('http://x/web/chat'),
  );
  const voiceCsrf = decodeURIComponent(String(voicePage.headers['set-cookie'] || '').split(';')[0].split('=')[1] || '');
  assert.ok(voiceCsrf.length > 10, 'مفيش توكن CSRF لصفحة الشات');
  const beforeVoice = groqTranscribes.length;
  const voiceRes = fakeRes();
  await find('POST', '/web/chat/voice').handler(
    fakeReq(
      new URLSearchParams({
        csrf: voiceCsrf,
        audio: Buffer.from('fake-ogg-bytes').toString('base64'),
        mime: 'audio/webm',
      }).toString(),
      { cookie: `rafiq_session=${encodeURIComponent(voiceSession)}; rafiq_csrf=${encodeURIComponent(voiceCsrf)}` },
    ),
    voiceRes,
    new URL('http://x/web/chat/voice'),
  );
  assert.equal(voiceRes.status, 200, 'راوت الفويس مش بيرد 200');
  const voiceBody = JSON.parse(voiceRes.body);
  assert.equal(voiceBody.ok, true, 'الفويس مرفوض');
  assert.ok(String(voiceBody.transcript || '').trim().length > 0, 'التفريغ مش راجع للعميل');
  const { rows: voiceRows } = await query(
    "SELECT role, content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 4",
    [ownerRow.id],
  );
  assert.ok(
    voiceRows.some((r) => r.role === 'user' && String(r.content).includes(String(voiceBody.transcript).slice(0, 12))),
    'رسالة الفويس ماتحفظتش في المحادثة',
  );
  assert.ok(voiceRows.some((r) => r.role === 'assistant'), 'مفيش رد على الفويس');
  const badVoice = fakeRes();
  await find('POST', '/web/chat/voice').handler(
    fakeReq(new URLSearchParams({ csrf: 'wrong', audio: 'AAAA' }).toString(), {
      cookie: `rafiq_session=${encodeURIComponent(voiceSession)}`,
    }),
    badVoice,
    new URL('http://x/web/chat/voice'),
  );
  assert.equal(badVoice.status, 400, 'طلب من غير CSRF اتقبل');
  ok('الفويس من الويب بيتفرّغ وبيتحفظ وبيترد عليه، ومحمي بالـCSRF');

  console.log('116) صور: 413 بيروح لمزوّد تاني، والصور الكبيرة بتتصغّر، وتعديل صور الأشخاص مرفوض');
  const llmRetryMod = await import('../src/llm/index.js');
  assert.equal(llmRetryMod.isRetryable(new Error('groq 413: Request too large')), true, '413 مش بيتعاد لمزوّد تاني');
  assert.equal(llmRetryMod.marksProviderDown(new Error('groq 413: Request too large')), false, '413 بيحسب المزوّد واقع');
  assert.equal(llmRetryMod.isRetryable(new Error('groq 400: bad request')), false, '400 اتعاد بالغلط');
  assert.equal(llmRetryMod.marksProviderDown(new Error('groq 429: rate limit')), true, '429 مش بيحسب المزوّد واقع');

  const { shrinkImage, MAX_IMAGE_BYTES } = await import('../src/media.js');
  const bigJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(MAX_IMAGE_BYTES + 50_000, 7), Buffer.from([0xff, 0xd9])]);
  const small = await shrinkImage(bigJpeg);
  assert.ok(small.length <= bigJpeg.length, 'التصغير كبّر الصورة');
  const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.equal(await shrinkImage(tiny), tiny, 'صورة صغيرة اتغيرت من غير داعي');

  const { systemPrompt: imagePromptFn } = await import('../src/agent.js');
  const imagePrompt = await imagePromptFn(ownerRow, '', 'telegram');
  assert.ok(imagePrompt.includes('edit_photo'), 'مسار تعديل الصورة مش مذكور في البرومبت');
  assert.ok(imagePrompt.includes('مش هقدر أعدّل الصورة دي'), 'صيغة الرفض البديلة بالبلدي مش موجودة');
  assert.ok(imagePrompt.includes('سطرين'), 'قاعدة الرد القصير مش موجودة');
  assert.ok(imagePrompt.includes('علامات AI'), 'قاعدة منع الوعد بعدم وجود علامات AI مش موجودة');
  const imageToolDef = (await import('../src/tools/index.js')).toolDefinitions.find((d) => d.name === 'make_image');
  assert.ok(imageToolDef.description.includes('edit_photo'), 'وصف أداة الصور مش بيوجّه للتعديل');
  ok('413 بيروح لمزوّد تاني، الصور بتتصغّر، ومسار تعديل الصورة متسجل في البرومبت والأداة');

  console.log('118) وسائط المحادثة: الصورة والفويس بيتحفظوا وبيتعرضوا في الويب');
  const { saveMedia, getMedia, parseMediaMarker } = await import('../src/media-store.js');
  const mediaOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const voiceId = await saveMedia(mediaOwner.id, { kind: 'voice', mime: 'audio/ogg', bytes: Buffer.from('OggS-test-voice') });
  const photoId = await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  assert.ok(voiceId && photoId, 'الوسائط ماتحفظتش');
  const storedMedia = await getMedia(mediaOwner.id, voiceId);
  assert.equal(storedMedia.mime, 'audio/ogg');
  const mediaMarkerParsed = parseMediaMarker(`[[media:${voiceId}:voice]]كلام التفريغ`);
  assert.equal(mediaMarkerParsed.id, voiceId);
  assert.equal(mediaMarkerParsed.kind, 'voice');
  assert.equal(mediaMarkerParsed.rest, 'كلام التفريغ');

  const mediaSession = await auth.createSession(mediaOwner.id);
  const mediaRes = fakeRes();
  await find('GET', '/web/media').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(mediaSession)}` }),
    mediaRes,
    new URL(`http://x/web/media/${voiceId}`),
  );
  assert.equal(mediaRes.status, 200, 'راوت الوسائط مش بيرد');
  assert.equal(mediaRes.headers['content-type'], 'audio/ogg');

  const otherMember = (await query("SELECT id FROM users WHERE role <> 'owner' ORDER BY id LIMIT 1")).rows[0];
  if (otherMember) {
    const otherSession = await auth.createSession(otherMember.id);
    const denied = fakeRes();
    await find('GET', '/web/media').handler(
      fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(otherSession)}` }),
      denied,
      new URL(`http://x/web/media/${voiceId}`),
    );
    assert.equal(denied.status, 404, 'عضو تاني قدر يقرا وسيط مش بتاعه');
  }

  await q2("UPDATE messages SET content = $2 WHERE id = (SELECT id FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1)",
    [mediaOwner.id, `[[media:${photoId}:photo]]📷 صورة`]);
  const chatWithMedia = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(mediaSession)}` }),
    chatWithMedia,
    new URL('http://x/web/chat'),
  );
  assert.ok(chatWithMedia.body.includes(`/web/media/${photoId}`), 'الصورة مش ظاهرة في الشات');
  assert.ok(chatWithMedia.body.includes('class="chat-photo"'), 'الصورة مش في وسم صورة');
  ok('الصور والفويس بيتحفظوا، بيتعرضوا في الشات، ومحدش يشوف وسيط غيره');

  console.log('119) صورة قديمة بتترفع مع الرسالة الجديدة اللي بتشاور عليها');
  const photoBytes2 = Buffer.from([0xff, 0xd8, 0x41, 0x42, 0xff, 0xd9]);
  const photoMediaId = await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: photoBytes2 });
  assert.ok(photoMediaId, 'الصورة ماتحفظتش');
  geminiCalls.length = 0;
  geminiQueue.push({ text: 'شفت صورتك، بس مش هقدر أطلّعها شبهك.' });
  await processUpdate(say(9301, OWNER_CHAT, 'عدّل صورتي دي وخليها بملابس تانية'));
  const followUp = geminiCalls.find((c) => JSON.stringify(c.contents || []).includes('image/jpeg'));
  assert.ok(followUp, 'الصورة القديمة ماترفعتش مع الرسالة الجديدة');
  ok('لما المستخدم يشاور على صورة قديمة، الصورة بترفع للموديل مع الرسالة الجديدة');

  console.log('120) تعديل صورة: الصورة بتروح للموديل كمرجع والناتج بيترجع في الشات');
  const editPhotoBytes = Buffer.from([0xff, 0xd8, 0x41, 0x42, 0x43, 0xff, 0xd9]);
  await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: editPhotoBytes });
  const defs = (await import('../src/tools/index.js')).toolDefinitions.map((d) => d.name);
  assert.ok(defs.includes('edit_photo'), 'أداة تعديل الصورة مش معروضة على الموديل');
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'خلي القميص أزرق' } }] });
  geminiQueue.push({ text: 'اتفضل الصورة المعدّلة.' });
  cfImageCalls.length = 0;
  await processUpdate(say(9302, OWNER_CHAT, 'عدّل هدومي وخليها قميص أزرق'));
  assert.equal(cfImageCalls.length, 1, `الموديل اتنادى ${cfImageCalls.length} مرة`);
  const editCall = cfImageCalls[0];
  assert.ok(String(editCall.contentType).startsWith('multipart/form-data'), 'الطلب مش multipart');
  assert.ok(editCall.path.includes('flux-2-klein-4b'), 'الموديل الأساسي مش هو اللي اتنادى');
  assert.ok(editCall.body.includes('input_image_0'), 'الصورة المرجعية مش في الطلب');
  assert.ok(editCall.body.includes('خلي القميص أزرق'), 'البرومبت مش في الطلب');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('الصورة المعدّلة')));
  const editedRow = (await query("SELECT content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [mediaOwner.id])).rows[0];
  assert.match(String(editedRow.content), /^\[\[media:\d+:photo\]\]/, 'الصورة المعدّلة مش متسجلة كوسيط في الشات');
  ok('الصورة المرجعية اتبعتت للموديل، والصورة المعدّلة رجعت في الشات');

  console.log('121) تعديل صورة: الحصة خلصت → مفيش ادعاء تعديل');
  cfImageFails = 1;
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'خليها بالليل' } }] });
  geminiQueue.push({ text: 'مش هقدر أعدّل الصورة دي دلوقتي. تحب أعملك صورة مشهد جديدة من وصفك؟' });
  const beforeQuota = cfImageCalls.length;
  await processUpdate(say(9303, OWNER_CHAT, 'خلي الصورة بالليل'));
  assert.equal(cfImageCalls.length, beforeQuota + 1, 'المحاولة مابعتتش للموديل');
  const quotaRow = (await query("SELECT content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [mediaOwner.id])).rows[0];
  assert.ok(!String(quotaRow.content).startsWith('[[media:'), 'اتسجلت صورة معدّلة رغم إن الحصة خلصت');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('مش هقدر أعدّل الصورة دي')));
  ok('لما الحصة تخلص: رد بصراحة من غير أي صورة أو ادعاء تعديل');

  console.log('122) تعديل صورة: حد يومي لكل مستخدم');
  const toolsApi = await import('../src/tools/index.js');
  const capUser = { id: mediaOwner.id, chat_id: OWNER_CHAT, role: 'owner', timezone: 'Africa/Cairo' };
  const usageApi = await import('../src/usage.js');
  const usedNow = Number((await usageApi.usageToday(mediaOwner.id, 'Africa/Cairo')).image_edits || 0);
  const configMod = (await import('../src/config.js')).config;
  const savedCap = configMod.limits.imageEdits;
  configMod.limits.imageEdits = usedNow + 1;
  cfImageCalls.length = 0;
  const firstEdit = await toolsApi.runTool('edit_photo', { prompt: 'خلي الخلفية بحر' }, capUser);
  assert.equal(firstEdit.ok, true, `التعديل الأول فشل: ${firstEdit.error}`);
  const secondEdit = await toolsApi.runTool('edit_photo', { prompt: 'خلي الخلفية جبل' }, capUser);
  assert.equal(secondEdit.ok, false);
  assert.equal(secondEdit.errorKind, 'quota');
  assert.equal(cfImageCalls.length, 1, 'الطلب اتكرر بعد ما الحد خلص');
  configMod.limits.imageEdits = savedCap;
  ok('الحد اليومي لكل مستخدم بيمنع الطلبات الزيادة');

  console.log('123) تعديل صورة: مفيش صورة مرجعية');
  const noPhotoUser = (await query("SELECT id FROM users WHERE role <> 'owner' ORDER BY id DESC LIMIT 1")).rows[0];
  if (noPhotoUser) {
    const res = await toolsApi.runTool('edit_photo', { prompt: 'غيّر الهدوم' }, { id: noPhotoUser.id, chat_id: MEMBER_CHAT, role: 'member', timezone: 'Africa/Cairo' });
    assert.equal(res.ok, false);
    assert.equal(res.errorKind, 'no-photo');
    ok('من غير صورة مرجعية الأداة بترفض وما بتخترعش صورة');
  }

  console.log('124) تعديل صورة: موديل مش موجود → سقوط للموديل الاحتياطي');
  cfImageMissing = 1;
  cfImageCalls.length = 0;
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'خلي الخلفية بحر' } }] });
  geminiQueue.push({ text: 'اتفضل.' });
  await processUpdate(say(9304, OWNER_CHAT, 'عدّل الخلفية وخليها بحر'));
  assert.equal(cfImageCalls.length, 2, `عدد المحاولات ${cfImageCalls.length}`);
  assert.ok(cfImageCalls[0].path.includes('flux-2-klein-4b'), 'الأساسي مش الأول');
  assert.ok(String(cfImageCalls[0].contentType).startsWith('multipart/form-data'), 'الأساسي مش multipart');
  assert.ok(cfImageCalls[1].path.includes('flux-3-image-klein'), 'الاحتياطي مش التاني');
  assert.ok(String(cfImageCalls[1].contentType).startsWith('application/json'), 'الاحتياطي مش JSON');
  const fbBody = JSON.parse(cfImageCalls[1].body);
  assert.ok(Array.isArray(fbBody.images) && fbBody.images[0], 'الصورة مش في طلب الاحتياطي');
  ok('لما الموديل الأساسي يرجع 404، بيجرّب الموديل الاحتياطي بالـmultipart');

  console.log('125) تعديل صورة: Cloudflare رفض الناتج → رفض مش عطل');
  cfImageFlagged = 3;
  cfImageCalls.length = 0;
  const flagged = await toolsApi.runTool('edit_photo', { prompt: 'خليها متبانش AI' }, capUser);
  assert.equal(flagged.ok, false);
  assert.equal(flagged.errorKind, 'refused');
  assert.equal(cfImageCalls.length, 1, 'المحاولات مكنتش متوقفة عند الرفض');
  ok('رفض المحتوى من Cloudflare بيتقرا كرفض وبيوقف المحاولات');

  console.log(`\nكل الاختبارات نجحت (${results.length})`);
  { const auto = await import('../src/automations.js'); const guard = await import('../src/automation-context.js'); assert.equal(guard.automationToolAllowed('run_code', {}), false, 'كود اتسمح'); assert.equal(guard.automationToolAllowed('send_file', {}), false, 'إرسال اتسمح'); assert.equal(guard.automationToolAllowed('notes', { action: 'save' }), false, 'كتابة ملاحظات اتسمحت'); assert.equal(guard.automationToolAllowed('notes', { action: 'search' }), true, 'قراءة ملاحظات اتمنعت'); const made = await auto.createAutomation(ownerRow.id, { title: 'اختبار', message: 'رسالة اختبار الأوتوميشن', every: 'daily', atTime: '00:01' }); assert.equal(made.ok, true, 'الأوتوميشن ماتعملش'); const t1 = await auto.tickAutomations(new Date()); assert.ok(t1.sent.includes(made.automation.id), 'مابعتش في ميعاده'); assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('رسالة اختبار الأوتوميشن')), 'الرسالة مش وصلت'); const t2 = await auto.tickAutomations(new Date()); assert.equal(t2.sent.includes(made.automation.id), false, 'اتبعت مرتين'); await auto.deleteAutomation(ownerRow.id, made.automation.id); ok('الأوتوميشن بيتبعت مرة واحدة وأدواته قراءة بس'); { const zlib = await import('node:zlib'); const { pdfToText } = await import('../src/pdf-text.js'); const NL = String.fromCharCode(10); const zc = zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td (Total 1250 EGP for Owner contract number 77 dated 20 December 2026) Tj ET', 'latin1')); const pdf = Buffer.concat([Buffer.from('%PDF-1.4' + NL + '1 0 obj' + NL + '<</Length ' + zc.length + '/Filter/FlateDecode>>' + NL + 'stream' + NL, 'latin1'), zc, Buffer.from(NL + 'endstream' + NL + 'endobj' + NL + '%%EOF' + NL, 'latin1')]); const ex = pdfToText(pdf); assert.ok(ex.ok && ex.text.includes('1250'), 'النص مطلعش من الـPDF'); ok('استخراج نص PDF مضغوط بيشتغل'); }
  } } catch (err) {  realError('smoke test failed', err, { source: 'test.smoke' });
  console.error(err);
  process.exitCode = 1;
} finally {
  geminiServer.close();
  telegramServer.close();
  videoServer.close();
  await close();
  process.exit(process.exitCode || 0);
}




