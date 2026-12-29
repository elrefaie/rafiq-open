// Full smoke test: runs the service with a fake model and fake Telegram against a real Postgres.
// Run it with: npm run smoke  (needs DATABASE_URL in the environment)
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
// How many times a Telegram send fails once (simulating a network drop).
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
// Image editing: how many deliberate failures, and the requests that reached the model.
let cfImageFails = 0;
let cfImageMissing = 0;
let cfImageFlagged = 0;
const cfImageCalls = [];
// A deliberate delay on the fake Gemini: checks that a slow provider does not hold up the reply.
let geminiDelayMs = 0;

const geminiServer = http.createServer(async (req, res) => {
  const body = await readBody(req);
  const url = new URL(req.url, 'http://127.0.0.1');
  modelPaths.push(url.pathname);
  if (geminiDelayMs && url.pathname.startsWith('/v1beta')) {
    await new Promise((resolve) => setTimeout(resolve, geminiDelayMs));
  }

  // A fake image service (Pollinations): returns a small image.
  if (url.pathname.startsWith('/img/')) {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return;
  }

  // A fake news feed: one matching item, one general item that does not match, and one short item.
  if (url.pathname === '/newsfeed') {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item><title>Plastic raw material prices jump 15% after the dollar climbs</title><link>https://news.example/1</link><description><![CDATA[polymer and naphtha]]></description></item>
  <item><title>Plastic prices move in the local market today</title><link>https://news.example/4</link><description>market talk with no number</description></item>
  <item><title>Tonight's league match</title><link>https://news.example/2</link><description>sport</description></item>
  <item><title>Dollar</title><link>https://news.example/3</link><description>short</description></item>
</channel></rss>`);
    return;
  }

  // A fake Tavily search: returns two results.
  if (url.pathname === '/tavily/search') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      answer: 'There are two APEX projects on the freelance site.',
      results: [
        { title: 'Oracle APEX project', url: 'https://mostaql.com/project/2001', content: 'An APEX developer is wanted' },
        { title: 'ERP project', url: 'https://mostaql.com/project/2002', content: 'An ERP system on Oracle' },
      ],
    }));
    return;
  }

  // A fake link reader (r.jina.ai): a normal page, and a page that needs a sign-in.
  if (url.pathname.startsWith('/reader/')) {
    const target = url.pathname.replace('/reader/', '');
    if (target.includes('login-wall')) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Please sign in to continue reading this article.');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Title: A sample project

Terms: the price is 1200 EGP, delivery in 14 days, and payment in two instalments.
${'Page text. '.repeat(40)}`);
    return;
  }

  // A fake freelance RSS feed: two matching projects and one that does not match.
  if (url.pathname === '/rss') {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item><title>Oracle APEX developer wanted to build an invoicing system</title><link>https://mostaql.com/project/1001</link><description><![CDATA[APEX project and ZATCA]]></description><pubDate>Thu, 17 Dec 2026 22:00:00 +0000</pubDate></item>
  <item><title>Next.js developer for dashboard</title><link>https://mostaql.com/project/1002</link><description>React dashboard</description><pubDate>Thu, 17 Dec 2026 22:10:00 +0000</pubDate></item>
  <item><title>Graphic designer wanted</title><link>https://mostaql.com/project/1003</link><description>Photoshop</description></item>
</channel></rss>`);
    return;
  }

  // Audio transcription on Groq (multipart): it answers with text only, and the Gemini queue is untouched.
  if (url.pathname.endsWith('/audio/transcriptions')) {
    groqTranscribes.push(body.length);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: 'A voice message transcribed by Groq' }));
    return;
  }

  // Any OpenAI-compatible provider (Groq/OpenRouter) answers with the same fake replies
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
    const next = geminiQueue.shift() || { text: 'Okay' };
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

  // The image edit model on Cloudflare (multipart): answers with a base64 image.
  if (url.pathname.startsWith('/cf/run/')) {
    cfImageCalls.push({ path: url.pathname, contentType: req.headers['content-type'] || '', body });
    if (cfImageFails > 0) {
      cfImageFails -= 1;
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ code: 3040, message: 'daily neuron quota exceeded' }] }));
      return;
    }
    // Model missing: return 404 so the fallback to the second model is exercised.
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

  // The model list: used by the speech service to find a TTS model without a fixed name.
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

  // A fake Google provider: token + tokeninfo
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

  // An embedding request: return 768 numbers to check the dimensions are validated.
  if (url.pathname.endsWith(':embedContent')) {
    const parsedEmbed = JSON.parse(body || '{}');
    geminiCalls.push(parsedEmbed);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ embedding: { values: Array.from({ length: 768 }, (_, i) => (i % 7) / 100) } }));
    return;
  }

  const parsedBody = JSON.parse(body || '{}');
  geminiCalls.push(parsedBody);

  // A speech request: answer with PCM inside inlineData at 16000 so the code is checked to read
  // the rate from the response instead of assuming 24000.
  const wantsAudio = (parsedBody.generationConfig?.responseModalities || []).includes('AUDIO');
  if (wantsAudio) {
    const pcm = Buffer.alloc(16000 * 2 * 0.3); // 0.3 s, 16kHz, mono, s16
    for (let i = 0; i < pcm.length; i += 2) {
      pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 32000)), i);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [
      { inlineData: { mimeType: 'audio/L16;codec=pcm;rate=16000', data: pcm.toString('base64') } },
    ] } }] }));
    return;
  }

  // Replies tagged with when are picked by the last user message, so tests that send two
  // requests at once do not depend on the order they arrive in.
  const lastUserPart = JSON.stringify([...(parsedBody.contents || [])].reverse().find((c) => c.role === 'user') || '');
  const matchAt = geminiQueue.findIndex((entry) => entry.when && lastUserPart.includes(entry.when));
  const next = geminiQueue.splice(matchAt >= 0 ? matchAt : 0, 1)[0] || { text: 'Okay' };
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

// Fake Telegram files: file_id -> the path and the bytes (optionally a size larger than the real one).
const telegramFiles = new Map();

const telegramServer = http.createServer(async (req, res) => {
  // Downloading the file itself: GET /file/bot<token>/<path>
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

// A fake server for the video providers: the same shape as the real responses.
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
  // ---- GitHub ----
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
assert.equal(mmss(119), '1:59', '119 seconds is not 1:59');
assert.equal(mmss(59), '0:59', '59 seconds is not 0:59');
assert.equal(mmss(600), '10:00', '600 seconds is not 10:00');
assert.equal(mmss(0), '0:00', 'zero is not 0:00');
// A judgement about a link without a real HTTP request: the wrong reply that said "cannot reach
// it" without making a request. The rule has to stay in the prompt, and the tool has to say it tried.
const agentSrc = await fs.readFile(path.join(process.cwd(), 'src/agent.js'), 'utf8');
assert.ok(agentSrc.includes('forbidden without a real HTTP request'), 'the link rule is not in the prompt');
assert.ok(agentSrc.includes('I did not try'), 'the prompt does not stop guessing');
const linksSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/links.js'), 'utf8');
assert.ok(linksSrc.includes('attempted: true'), 'the link tool does not say the request went out');
assert.ok(linksSrc.includes('status: res.status'), 'the link tool does not return the status code');

// Form fields come back from the tool so a sign-in is sent correctly, and the password has no value.
const { parseForms } = await import('../src/tools/web-request.js');
const parsed = parseForms('<form method="POST" action="/ords/apex/wwv_flow.accept"><input type="hidden" name="p_flow_id" value="4500"><input type="text" name="P9999_USERNAME"><input type="password" name="P9999_PASSWORD" value="secret"></form>');
assert.equal(parsed.length, 1, 'the form was not parsed');
assert.equal(parsed[0].method, 'POST');
assert.equal(parsed[0].action, '/ords/apex/wwv_flow.accept');
assert.deepEqual(parsed[0].fields.map((f) => f.name), ['p_flow_id', 'P9999_USERNAME', 'P9999_PASSWORD']);
assert.equal(parsed[0].fields[2].value, '', 'the password value came back in the response');
const agentRules = await fs.readFile(path.join(process.cwd(), 'src/agent.js'), 'utf8');
assert.ok(agentRules.includes('The same rule applies to run_code'), 'the run_code rule is not in the prompt');
assert.ok(agentRules.includes('is not proof that the site is blocked'), 'the prompt does not stop claiming a block');
// The form chain: it has to be an exported function, and the tool has to declare it accepts submit_form.
const wrSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/web-request.js'), 'utf8');
const toolsIndexSrc = await fs.readFile(path.join(process.cwd(), 'src/tools/index.js'), 'utf8');
assert.ok(wrSrc.includes('export async function webRequest'), 'the form chain is missing');
assert.ok(wrSrc.includes('submit_form'), 'the form chain is not read from the argument');
assert.ok(toolsIndexSrc.includes('submit_form'), 'the tool does not declare submit_form to the model');
assert.ok(wrSrc.includes('args?.form && !args?.method'), 'a form alone does not trigger the chain');
assert.ok(wrSrc.includes('action,'), 'the final action is not returned in the response');
const { exportAllNotes } = await import('../src/notes.js');
const { runTool } = await import('../src/tools/index.js');

setErrorSink(saveError);
logger.info = () => {};
logger.warn = () => {};
const realError = logger.error.bind(logger);

const OWNER_CHAT = '555';
const MEMBER_CHAT = '777';
const sent = () => telegramCalls.filter((c) => c.method === 'sendMessage');
// The text exactly as it was sent (with the direction marks).
const rawTextsTo = (chatId) => sent().filter((c) => String(c.payload.chat_id) === chatId).map((c) => c.payload.text);
// The same text without the direction marks, so the older tests read plain words.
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

// A simple ZIP is built (stored, uncompressed) so reading it can be tested.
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
  ok('tables + user_id on messages, notes and reminders');

  console.log('2) first chat becomes the owner');
  geminiQueue.push({ text: 'Hello' });
  await processUpdate(say(1, OWNER_CHAT, 'hi'));
  const owner = (await query("SELECT * FROM users WHERE role = 'owner'")).rows[0];
  assert.ok(owner, 'no owner row');
  assert.equal(String(owner.chat_id), OWNER_CHAT);
  ok(`the first chat became the owner (user ${owner.id})`);

  console.log('3) reminder through the model tool call');
  geminiQueue.push(
    { toolCalls: [{ name: 'set_reminder', args: { text: 'drink water', when: 'in 10 minutes' }, thoughtSignature: 'sig-abc-123' }] },
    { text: 'Okay, I will remind you in 10 minutes.' },
  );
  await processUpdate(say(2, OWNER_CHAT, 'remind me to drink water in 10 minutes'));
  const reminder = (await query('SELECT * FROM reminders ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(reminder.user_id, owner.id);
  const minutesAhead = (new Date(reminder.due_at).getTime() - Date.now()) / 60000;
  assert.ok(minutesAhead > 9 && minutesAhead < 11, `due in ${minutesAhead} min`);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('remind you')));
  // The tool call signature has to come back in the next request (a Gemini 3 requirement)
  const roundTrip = geminiCalls.some((call) =>
    JSON.stringify(call.contents || []).includes('sig-abc-123'),
  );
  assert.ok(roundTrip, 'thoughtSignature did not round-trip to the next request');
  ok(`the reminder was saved, tied to the owner, and the tool signature round-tripped (${formatLocalFull(new Date(reminder.due_at))})`);

  console.log('4) notes save + markdown');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'notes',
          args: { action: 'save', title: 'Internet bill', body: 'The internet bill arrives on the 5th of every month', tags: ['bill', 'internet'] },
        },
      ],
    },
    { text: 'Saved it.' },
  );
  await processUpdate(say(3, OWNER_CHAT, 'save a note about the internet bill'));
  const note = (await query('SELECT * FROM notes ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(note.user_id, owner.id);
  const mdFiles = await fs.readdir(notesDir);
  assert.equal(mdFiles.length, 1, `markdown files: ${mdFiles}`);
  const md = await fs.readFile(path.join(notesDir, mdFiles[0]), 'utf8');
  assert.ok(md.includes('Internet bill') && md.startsWith('---'));
  ok(`the note was saved plus a Markdown file (${mdFiles[0]})`);

  console.log('5) notes search');
  geminiQueue.push(
    { toolCalls: [{ name: 'notes', args: { action: 'search', query: 'bill' } }] },
    { text: 'Found the internet bill note.' },
  );
  await processUpdate(say(4, OWNER_CHAT, 'show me the notes that mention bill'));
  const toolMsg = await query("SELECT content FROM messages WHERE role='tool' AND tool_name='notes' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(toolMsg.rows[0].content).count, 1);
  ok('the note search returned the right result');

  console.log('6) reminder delivery');
  await query("UPDATE reminders SET due_at = now() - interval '1 minute', status = 'pending' WHERE id = $1", [reminder.id]);
  const tick = await tickReminders();
  assert.equal(tick.sent.length, 1);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('⏰') && t.includes('drink water')));
  assert.equal((await query('SELECT status FROM reminders WHERE id = $1', [reminder.id])).rows[0].status, 'sent');
  ok('the reminder was sent to its owner chat and closed');

  console.log('7) daily summary');
  geminiQueue.push({ text: 'Today: a water reminder and the internet bill note.' });
  const summary = await tickDailySummary();
  assert.deepEqual(summary.sent, [owner.id]);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('Summary of the day')));
  assert.equal((await tickDailySummary()).skipped, 'nothing due');
  ok('the daily summary went out once a day only');

  console.log('7b) daily summary as a tool');
  geminiQueue.push({ toolCalls: [{ name: 'daily_summary', args: {} }] }, { text: 'Here is how today went.' });
  await processUpdate(say(5, OWNER_CHAT, 'summary of today'));
  const summaryTool = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='daily_summary' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(summaryTool.rows[0].content).ok, true);
  ok('the daily_summary tool returned a summary from the model');

  console.log('7c) a 429 from the model is retried');
  geminiQueue.push({ status: 429 }, { text: 'I replied after the retry.' });
  const retried = await processUpdate(say(55, OWNER_CHAT, 'say something'));
  assert.equal(retried.replied, true);
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('after the retry')));
  ok('a 429 is retried on its own and the user gets a reply');

  console.log('8) model failure goes to the error log');
  geminiQueue.push({ status: 400 }); // a 400 is not retried, so the request fails straight away
  await processUpdate(say(6, OWNER_CHAT, 'say something'));
  // The write happens in the background, so wait until it shows up instead of a fixed delay that fails on slow servers.
  let errs = { rows: [] };
  for (let attempt = 0; attempt < 20; attempt += 1) {
    errs = await query('SELECT source, message FROM error_log ORDER BY id DESC LIMIT 5');
    if (errs.rows.some((e) => e.message.includes('Gemini 400'))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(errs.rows.some((e) => e.message.includes('Gemini 400')), JSON.stringify(errs.rows));
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('Something went wrong')));
  ok('the failure was logged in error_log and the user got a clear message');

  console.log('9) http: health + webhook dedupe');
  const server = createServer();
  const port = await listen(server);
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.db_ok, true);
  assert.equal(health.counts, undefined, 'the public /health exposes numbers');

  geminiQueue.push({ text: 'Hello' });
  const update = say(9001, OWNER_CHAT, 'hey');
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
  ok('/health works, and the webhook refuses the wrong secret and blocks duplicates');

  console.log('10) a stranger gets a pending account, an invite code lets someone in');
  const stranger = await processUpdate(say(7, '999', 'hi'));
  assert.equal(stranger.replied, 'pending created', 'the stranger got no waiting reply');
  const strangerRow = (await query("SELECT status, role FROM users WHERE chat_id = '999'")).rows[0];
  assert.ok(strangerRow, 'no account was created for the stranger');
  assert.equal(strangerRow.status, 'pending', 'the stranger account was made active without approval');
  assert.equal(strangerRow.role, 'member');
  assert.ok(
    textsTo(OWNER_CHAT).some((t) => t.includes('Someone new') && t.includes('#')),
    'the owner got no notice about the new account',
  );
  const strangerAgain = await processUpdate(say(71, '999', 'answer me then'));
  assert.equal(strangerAgain.replied, 'pending', 'a pending account got a reply');

  // /start does not call the model, so the reply is canned
  await processUpdate(say(8, MEMBER_CHAT, '/start invite-abc'));
  const member = (await query("SELECT * FROM users WHERE invite_code = 'invite-abc'")).rows[0];
  assert.ok(member, 'member not created');
  assert.equal(member.invite_code, 'invite-abc');
  assert.ok(textsTo(MEMBER_CHAT).some((t) => t.includes('Rafiq')));
  ok('a stranger chat is refused, and an invite code added a new member');

  const reused = await processUpdate(say(9, '888', '/start invite-abc'));
  assert.equal(reused.ignored, 'no access', 'a used code created an account');
  assert.equal((await query("SELECT count(*)::int AS c FROM users WHERE chat_id = '888'")).rows[0].c, 0);
  ok('the same invite code cannot be used twice');

  console.log('11) each user sees only their own data');
  geminiQueue.push(
    { toolCalls: [{ name: 'notes', args: { action: 'search', query: 'bill' } }] },
    { text: 'No notes.' },
  );
  await processUpdate(say(10, MEMBER_CHAT, 'show me the notes that mention bill'));
  const memberSearch = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='notes' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(memberSearch.rows[0].content).count, 0);
  const memberMsgs = await query('SELECT count(*)::int AS c FROM messages WHERE user_id = $1', [member.id]);
  assert.ok(memberMsgs.rows[0].c >= 2);
  ok('the new member cannot see the owner notes');

  console.log('12) reminders go to the right chat');
  geminiQueue.push(
    { toolCalls: [{ name: 'set_reminder', args: { text: 'a call', when: 'in 5 minutes' } }] },
    { text: 'Okay' },
  );
  await processUpdate(say(11, MEMBER_CHAT, 'remind me about a call in 5 minutes'));
  const memberReminder = (await query('SELECT * FROM reminders ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(memberReminder.user_id, member.id);
  await query("UPDATE reminders SET due_at = now() - interval '1 minute', status = 'pending' WHERE id = $1", [memberReminder.id]);
  const tick2 = await tickReminders();
  assert.equal(tick2.sent.length, 1);
  assert.ok(textsTo(MEMBER_CHAT).some((t) => t.includes('a call')));
  ok('the member reminder went to the member chat, not the owner');

  console.log('13) notes re-export after the files disappear');
  await fs.rm(notesDir, { recursive: true, force: true });
  const exported = await exportAllNotes();
  assert.equal(exported.written, 1);
  ok('note files come back from the database when they are deleted');

  console.log('14) time parsing');
  const now = new Date('2026-12-16T20:50:00Z');
  assert.equal(formatLocalFull(parseWhen('in 10 minutes', { now }).due), 'Wednesday 16/12/2026 23:00');
  assert.equal(formatLocalFull(parseWhen('tomorrow at 9 am', { now }).due), 'Thursday 17/12/2026 09:00');
  assert.equal(parseWhen('just talk', { now }).ok, false);
  ok('time parsing works');

  console.log('15) voice: it is transcribed and the reply goes to the chat');
  telegramFiles.set('VOICE1', { path: 'voice/file_1.ogg', bytes: Buffer.from('OggS-fake-voice-bytes') });
  const voiceBefore = geminiCalls.length;
  geminiQueue.push({ text: 'remind me to pay the internet bill tomorrow morning' }); // the transcription
  geminiQueue.push({ text: 'Okay, I will remind you tomorrow morning.' }); // the reply
  await processUpdate(
    withMedia(20, OWNER_CHAT, { voice: { file_id: 'VOICE1', mime_type: 'audio/ogg', file_size: 21, duration: 3 } }),
  );
  const transcription = geminiCalls[voiceBefore] || {};
  assert.ok(
    JSON.stringify(transcription.contents || []).includes('"mimeType":"audio/ogg"'),
    'the audio never reached the model',
  );
  const transcriptRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  // The voice note itself is stored as media, and its marker is stored before the text so the chat shows a player.
  assert.match(transcriptRow.rows[0].content, /^\[\[media:\d+:voice\]\]/);
  assert.equal(
    transcriptRow.rows[0].content.replace(/^\[\[media:\d+:voice\]\]/, ''),
    'remind me to pay the internet bill tomorrow morning',
  );
  // A reply to a voice note becomes a voice note, and the written text is not sent with it.
  const firstVoiceReply = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(firstVoiceReply && firstVoiceReply.multipart && firstVoiceReply.bytes > 500, 'there was no voice reply to the voice note');
  assert.ok(!textsTo(OWNER_CHAT).some((t) => t.includes('remind you tomorrow')), 'the voice reply was also sent as text');
  ok('the voice note was transcribed, stored in the conversation, and the reply came back as a voice note');

  console.log('16) a photo reaches the model inline with its caption');
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  telegramFiles.set('PHOTO1', { path: 'photos/file_2.jpg', bytes: photoBytes });
  geminiQueue.push({ text: 'This bill is electricity, 340 EGP.' });
  await processUpdate(
    withMedia(21, OWNER_CHAT, { photo: [{ file_id: 'PHOTO1', file_size: photoBytes.length }] }, 'how much is this bill?'),
  );
  const photoInline = (lastRequest().contents || [])
    .flatMap((c) => c.parts || [])
    .find((p) => p.inlineData);
  assert.ok(photoInline, 'the photo never reached the model');
  assert.equal(photoInline.inlineData.mimeType, 'image/jpeg');
  assert.equal(photoInline.inlineData.data, photoBytes.toString('base64'));
  assert.ok(JSON.stringify(lastRequest().contents).includes('how much is this bill?'));
  const photoRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  assert.match(photoRow.rows[0].content, /^\[\[media:\d+:photo\]\]/);
  assert.equal(
    photoRow.rows[0].content.replace(/^\[\[media:\d+:photo\]\]/, ''),
    '📷 Photo — how much is this bill?',
  );
  ok('the photo arrived inline and the caption was stored with it');

  console.log('17) a text file is read as plain text');
  const txtBytes = Buffer.from('Bill items:\n1) internet subscription 300\n2) tax 40\n', 'utf8');
  telegramFiles.set('TXT1', { path: 'documents/file_3.txt', bytes: txtBytes });
  geminiQueue.push({ text: 'The file has two items.' });
  await processUpdate(
    withMedia(22, OWNER_CHAT, {
      document: { file_id: 'TXT1', file_name: 'invoice.txt', mime_type: 'text/plain', file_size: txtBytes.length },
    }),
  );
  const txtRequest = JSON.stringify(lastRequest().contents || []);
  assert.ok(txtRequest.includes('internet subscription 300'), 'the text file contents never arrived');
  assert.ok(!txtRequest.includes('inlineData'), 'the text file was sent inline instead of as text');
  const txtRow = await query("SELECT content FROM messages WHERE role='user' ORDER BY id DESC LIMIT 1");
  assert.equal(
    txtRow.rows[0].content.replace(/^\[\[media:\d+:[a-z]+\]\]/, ''),
    '📎 File: invoice.txt',
  );
  ok('the text file was read, and where it is stored is clear');

  console.log('18) an unsupported type is stated plainly without calling the model');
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
  assert.equal(geminiCalls.length, unsupportedBefore, 'the model was called for an unsupported type');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('I cannot read') && t.includes('contract.pptx')));
  ok('an unsupported file gets a clear reply instead of failing silently');

  console.log('19) a file over the limit');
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
  assert.equal(geminiCalls.length, bigBefore, 'a large file was sent to the model');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('15 MB')));
  ok('a file over the limit gets a reply that says why');

  console.log('20) a Fablun video is generated and sent in the chat');
  const sentVideo = () => telegramCalls.filter((c) => c.method === 'sendVideo');
  geminiQueue.push(
    { toolCalls: [{ name: 'make_video', args: { prompt: 'desert at golden hour, slow dolly', seconds: 5 } }] },
    { text: 'The video is ready above.' },
  );
  await processUpdate(say(30, OWNER_CHAT, 'make a video of the desert at sunset'));
  const fablunCreate = videoCalls.find(
    (c) => c.method === 'POST' && c.path === '/api/v3/contents/generations/tasks',
  );
  assert.ok(fablunCreate, 'Fablun was never called');
  assert.equal(fablunCreate.body.model, 'h3-pro');
  assert.equal(fablunCreate.body.duration, 5);
  assert.equal(fablunCreate.headers.authorization, 'Bearer fablun-test-key');
  assert.ok(
    sentVideo().some((c) => c.payload.video === 'https://cdn.example/fablun.mp4'),
    'the video was not sent',
  );
  const videoToolRow = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='make_video' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(JSON.parse(videoToolRow.rows[0].content).ok, true);
  ok('Fablun rendered the video and it was sent as a file, not just a link');

  console.log('21) JSON2Video assembles scenes from text');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'make_video',
          args: { provider: 'json2video', prompt: 'First title\nSecond title', seconds: 8 },
        },
      ],
    },
    { text: 'The second video is ready.' },
  );
  await processUpdate(say(31, OWNER_CHAT, 'make a video with these titles'));
  const j2vCreate = videoCalls.find((c) => c.method === 'POST' && c.path === '/v2/movies');
  assert.ok(j2vCreate, 'JSON2Video was never called');
  assert.equal(j2vCreate.headers['x-api-key'], 'j2v-test-key');
  assert.equal(j2vCreate.body.scenes.length, 2);
  assert.ok(j2vCreate.body.scenes[0].elements[0].text.includes('First title'));
  assert.ok(sentVideo().some((c) => c.payload.video === 'https://cdn.example/json2video.mp4'));
  ok('JSON2Video assembled both scenes and sent the video');

  console.log('22) SiliconFlow: a MiniMax-H3 scene');
  geminiQueue.push(
    {
      toolCalls: [
        {
          name: 'make_video',
          args: { provider: 'siliconflow', prompt: 'a slow dolly over desert dunes', seconds: 8 },
        },
      ],
    },
    { text: 'The third video is ready.' },
  );
  await processUpdate(say(32, OWNER_CHAT, 'make another scene with SiliconFlow'));
  const sfSubmit = videoCalls.find((c) => c.method === 'POST' && c.path === '/v1/video/submit');
  assert.ok(sfSubmit, 'SiliconFlow was never called');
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
  ok('SiliconFlow generated the scene, the video was sent, and the commercial-use limit came back in the tool result');

  console.log('23) a member cannot see the owner tools');
  geminiQueue.push({ text: 'Yes, I can help you with notes and reminders.' });
  await processUpdate(say(33, MEMBER_CHAT, 'can you make a video?'));
  const memberTools = (lastRequest().tools?.[0]?.functionDeclarations || []).map((t) => t.name);
  assert.ok(!memberTools.includes('make_video'), 'make_video was offered to a member');
  assert.ok(memberTools.includes('notes'), 'the normal tools disappeared for the member');
  const memberUser = (await query("SELECT * FROM users WHERE role = 'member' LIMIT 1")).rows[0];
  const forced = await runTool('make_video', { prompt: 'x' }, memberUser);
  assert.equal(forced.ok, false, 'a member managed to run an owner tool');
  const ownerUser2 = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const ownerTools = await query('SELECT 1');
  assert.ok(ownerUser2, 'the owner is missing');
  ok('the paid tool was hidden from the member and kept for the owner');

  console.log('24) run_code runs the code outside Rafiq');
  geminiQueue.push(
    { toolCalls: [{ name: 'run_code', args: { language: 'python', code: 'print(sum(range(5)))' } }] },
    { text: 'The code printed 10.' },
  );
  await processUpdate(say(34, OWNER_CHAT, 'run code that adds 0 to 4'));
  const codeCall = videoCalls.find((c) => c.method === 'POST' && c.path === '/submissions');
  assert.ok(codeCall, 'Judge0 was never called');
  assert.equal(codeCall.body.language_id, 71);
  assert.ok(codeCall.body.source_code.includes('sum(range(5))'));
  const codeRow = await query(
    "SELECT content FROM messages WHERE role='tool' AND tool_name='run_code' ORDER BY id DESC LIMIT 1",
  );
  const codeResult = JSON.parse(codeRow.rows[0].content);
  assert.equal(codeResult.ok, true);
  assert.equal(codeResult.stdout, '10\n');
  ok('the code ran in an external sandbox and the output came back');

  console.log('25) the new limits reached the model');
  const limitsReq = lastRequest();
  const outputCap = limitsReq.max_tokens ?? limitsReq.generationConfig?.maxOutputTokens;
  assert.equal(outputCap, 8192);
  ok('the reply cap is now 8192 tokens');

  console.log('26) GitHub: writing to the base branch is blocked');
  const before = videoCalls.length;
  const blocked = await runTool('repo', { action: 'write', path: 'a.js', content: 'x', branch: 'main' }, ownerUser2);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /base branch/);
  assert.equal(videoCalls.length, before, 'a write to main went out to the network');
  ok('the write to main was refused before any request went out');

  console.log('27) GitHub: branch, write, PR and following the tests');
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
  ok('the branch, the write, the PR and the test log all work');

  console.log('28) GitHub is closed to a member');
  const memberRepo = await runTool('repo', { action: 'list' }, memberUser);
  assert.equal(memberRepo.ok, false);
  const memberTools2 = (await (async () => {
    geminiQueue.push({ text: 'Okay' });
    await processUpdate(say(35, MEMBER_CHAT, 'get the files from the repo'));
    return (lastRequest().tools?.[0]?.functionDeclarations || []).map((t) => t.name);
  })());
  assert.ok(!memberTools2.includes('repo'), 'repo was offered to a member');
  ok('the member cannot see the repository tool');

  console.log('29) routing: code goes to Groq');
  providerHealthMod.reset();
  modelPaths.length = 0;
  geminiQueue.push({ text: 'From Groq' });
  await processUpdate(say(36, OWNER_CHAT, 'write me a python function that adds two numbers'));
  assert.ok(modelPaths.includes('/groq/chat/completions'), `not Groq: ${modelPaths.join(',')}`);
  assert.ok(!modelPaths.includes('/v1beta/models/gemini-test:generateContent'));
  ok('a request containing code went to Groq, not Gemini');

  console.log('30) routing: an ordinary conversation stays on Gemini');
  providerHealthMod.reset();
  modelPaths.length = 0;
  geminiQueue.push({ text: 'Welcome' });
  await processUpdate(say(37, OWNER_CHAT, 'hello Rafiq'));
  assert.ok(modelPaths.some((p) => p.includes('generateContent')), `not Gemini: ${modelPaths.join(',')}`);
  ok('the ordinary conversation stayed on Gemini');

  console.log('31) fallback: a 429 from one provider moves to the next straight away');
  providerHealthMod.reset();
  modelPaths.length = 0;
  groqFails = 20; // more than the number of Groq models, so it really fails and moves to the next provider
  cfFails = 5; // and Cloudflare too, so the chain reaches Gemini
  geminiQueue.push({ text: 'I replied from Gemini after Groq refused' });
  const fb = await processUpdate(say(38, OWNER_CHAT, 'write a small python script'));
  assert.equal(fb.replied, true);
  assert.ok(modelPaths.includes('/groq/chat/completions'), 'Groq was never tried');
  assert.ok(modelPaths.some((p) => p.includes('generateContent')), 'there was no fallback to Gemini');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('after Groq refused')));
  ok('the 429 from Groq and Cloudflare was covered by Gemini and the user got a reply');

  console.log('32) a normal zip: a tree plus the text file contents');
  const goodZip = makeZip([
    { name: 'src/app.js', content: 'console.log("hi")' },
    { name: 'README.md', content: '# project' },
    { name: 'logo.exe', content: Buffer.from([0x4d, 0x5a, 0x00, 0x01]) },
  ]);
  telegramFiles.set('ZIP1', { path: 'documents/file_1.zip', bytes: goodZip });
  geminiQueue.push({ text: 'The archive has two files.' });
  await processUpdate(
    withMedia(40, OWNER_CHAT, {
      document: { file_id: 'ZIP1', file_name: 'code.zip', mime_type: 'application/zip', file_size: goodZip.length },
    }),
  );
  const zipText = JSON.stringify(lastRequest().contents || []);
  assert.ok(zipText.includes('src/app.js'), 'the file tree is missing');
  assert.ok(zipText.includes('console.log'), 'the file contents are missing');
  assert.ok(zipText.includes('README.md'));
  assert.ok(!zipText.includes('logo.exe ---'), 'the executable was sent to the model');
  ok('the zip was unpacked, text and code arrived, and the executable was skipped');

  console.log('33) a zip containing .. is refused');
  const evilZip = makeZip([{ name: '../../etc/passwd', content: 'root:x:0:0' }]);
  telegramFiles.set('ZIP2', { path: 'documents/file_2.zip', bytes: evilZip });
  const beforeEvil = geminiCalls.length;
  await processUpdate(
    withMedia(41, OWNER_CHAT, {
      document: { file_id: 'ZIP2', file_name: 'evil.zip', mime_type: 'application/zip', file_size: evilZip.length },
    }),
  );
  assert.equal(geminiCalls.length, beforeEvil, 'the dangerous archive reached the model');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('unsafe path')));
  ok('the zip slip was refused before it reached the model');

  console.log('34) a huge zip is refused with a useful message');
  const huge = makeZip([{ name: 'big.txt', content: 'x'.repeat(2000) }]);
  // The size declared in the central directory is inflated so the limit is crossed without building 20 MB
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
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('larger than') && t.includes('MB')));
  ok('the huge archive tells the user why and asks for part of it');

  console.log('35) a zip with only binary files');
  const binZip = makeZip([{ name: 'data.bin2', content: Buffer.from([0, 1, 2, 3, 0, 255]) }]);
  telegramFiles.set('ZIP4', { path: 'documents/file_4.zip', bytes: binZip });
  const beforeBin = geminiCalls.length;
  await processUpdate(
    withMedia(43, OWNER_CHAT, {
      document: { file_id: 'ZIP4', file_name: 'bin.zip', mime_type: 'application/zip', file_size: binZip.length },
    }),
  );
  assert.equal(geminiCalls.length, beforeBin, 'a binary file reached the model');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('no text or code files')));
  ok('an all-binary archive gets a clear reply');

  console.log('36) voice: a 429 from Gemini falls back to Groq for transcription');
  const voiceBytes = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
  telegramFiles.set('VOICE2', { path: 'voice/file_2.oga', bytes: voiceBytes });
  // postJson retries twice on a 429, so three attempts are failed to make the fallback run.
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  const beforeGroq = groqTranscribes.length;
  await processUpdate(
    withMedia(50, OWNER_CHAT, { voice: { file_id: 'VOICE2', mime_type: 'audio/ogg', duration: 3 } }),
  );
  assert.equal(groqTranscribes.length, beforeGroq + 1, 'Groq was never called for the transcription');
  assert.ok(geminiCalls.some((c) => JSON.stringify(c).includes('A voice message transcribed by Groq')));
  ok('the transcription went to Groq and the fallback works');

  console.log('37) Groq: a model that returns 429 moves to the next model on the same provider');
  providerHealthMod.reset();
  failFirstGroqModel = true;
  geminiQueue.push({ text: 'From the second Groq model' });
  await processUpdate({ update_id: 51, message: { message_id: 510, chat: { id: OWNER_CHAT }, date: 0, text: 'explain recursion to me' } });
  failFirstGroqModel = false;
  assert.ok(geminiCalls.some((c) => c.model === 'test-groq-model-2'), 'it did not move to the second model');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('From the second Groq model')));
  ok('the second Groq model worked instead of the one that returned 429');

  console.log('38) Cloudflare Workers AI: when Gemini and Groq fail, it carries on');
  providerHealthMod.reset();
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  groqFails = 20;
  geminiQueue.push({ text: 'From Cloudflare' });
  await processUpdate({ update_id: 52, message: { message_id: 520, chat: { id: OWNER_CHAT }, date: 0, text: 'say hello' } });
  groqFails = 0;
  assert.ok(geminiCalls.some((c) => c.model === '@cf/test-model'), 'Cloudflare was never called');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('From Cloudflare')));
  ok('Cloudflare is now a layer in the chain');

  console.log('39) text direction: right-to-left text with a Latin name inside');
  const rtlLine = formatForRtl('\u0627\u0633\u062a\u062e\u062f\u0645 OpenAI \u0648\u062e\u0644\u0627\u0635');
  assert.ok(rtlLine.startsWith('\u200F'), 'no RLM at the start of the line');
  assert.ok(rtlLine.includes('\u2066OpenAI\u2069'), 'the Latin name is not isolated');

  console.log('40) text direction: a file path inside a right-to-left sentence');
  const rtlPath = formatForRtl('\u0627\u0644\u0645\u0644\u0641 \u0641\u064a /workspace/rafiq/src/app.js \u062e\u0644\u0627\u0635');
  assert.ok(rtlPath.includes('\u2066/workspace/rafiq/src/app.js\u2069'), 'the path is not isolated');

  console.log('41) text direction: plain English is left untouched');
  const pureEnglish = 'The file is at /workspace/rafiq/src/app.js';
  assert.equal(formatForRtl(pureEnglish), pureEnglish);
  assert.ok(!formatForRtl(pureEnglish).includes('\u200F'));

  console.log('42) text direction: a code block inside a right-to-left message stays clean');
  const withCode = formatForRtl('\u062c\u0631\u0651\u0628 \u062f\u0647:\n```js\nconst x = "OpenAI";\n```\n\u0648\u0628\u0639\u062f\u064a\u0646 \u0642\u0648\u0644\u064a');
  assert.ok(withCode.includes('\nconst x = "OpenAI";\n'), 'the code block changed');
  assert.ok(withCode.includes('\u200F'), 'the right-to-left line is not formatted');

  console.log('43) text direction: the real reply sent to Telegram is formatted');
  geminiQueue.push({ text: '\u0627\u0644\u0645\u0648\u062f\u064a\u0644 \u0627\u0633\u0645\u0647 gemini-3.5-flash-lite \u0648\u0634\u063a\u0627\u0644' });
  await processUpdate({ update_id: 53, message: { message_id: 530, chat: { id: OWNER_CHAT }, date: 0, text: '\u0627\u0633\u0645 \u0627\u0644\u0645\u0648\u062f\u064a\u0644 \u0627\u064a\u0647\u061f' } });
  const sentText = rawTextsTo(OWNER_CHAT).pop() || '';
  assert.ok(sentText.startsWith('\u200F'), 'the reply went out without an RLM');
  assert.ok(sentText.includes('\u2066gemini-3.5-flash-lite\u2069'), 'the model name is not isolated');
  ok('the formatting applies to every outgoing reply');

  console.log('44) freelance projects: the keyword filter and duplicate prevention');
  const { fetchFeed, matchesKeywords, saveNewJobs } = await import('../src/jobs.js');
  const { tickJobs } = await import('../src/scheduler.js');
  const feed = await fetchFeed();
  assert.equal(feed.length, 3, 'the RSS does not hold 3 projects');
  const matched = feed.filter((item) => matchesKeywords(item));
  assert.equal(matched.length, 2, 'the filter did not pick the right two projects');
  const first = await saveNewJobs(matched);
  assert.equal(first.length, 2, 'the first check has to record both');
  const second = await saveNewJobs(matched);
  assert.equal(second.length, 0, 'the same projects were recorded again');
  ok('the filter works and duplicates are blocked');

  console.log('45) freelance projects: the check notifies the owner only');
  const ownerMessagesBefore = rawTextsTo(OWNER_CHAT).length;
  const memberMessagesBefore = rawTextsTo(String(MEMBER_CHAT)).length;
  // Clear what was recorded so the test can send again
  await query('DELETE FROM job_posts');
  // 10:00 Cairo time = 08:00 UTC, inside the window where sending is allowed.
  const jobsTick = await tickJobs(new Date('2026-12-18T08:00:00Z'));
  assert.equal(jobsTick.fresh.length, 2, 'the check did not find the two projects');
  const newOwner = rawTextsTo(OWNER_CHAT).slice(ownerMessagesBefore).join('\n');
  assert.ok(newOwner.includes('freelance project') && newOwner.includes('mostaql.com/project/1001'));
  assert.equal(rawTextsTo(String(MEMBER_CHAT)).length, memberMessagesBefore, 'the member received something');

  console.log('46) expenses: "spent 250 on fuel" records a draft and sends a confirm button');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'log_expense', args: { action: 'log', amount: 250, category: 'fuel', note: 'car fuel' } }],
  });
  geminiQueue.push({ text: 'I sent you a confirm button.' });
  await processUpdate(say(60, OWNER_CHAT, 'spent 250 on fuel'));
  const draftMsg = sent().filter((c) => c.payload.reply_markup).pop();
  assert.ok(draftMsg, 'there is no message with buttons');
  assert.ok(JSON.stringify(draftMsg.payload.reply_markup).includes('exp:ok:'), 'the confirm button is missing');
  const { rows: draftRows } = await query("SELECT id, status, amount FROM expenses WHERE status = 'pending' ORDER BY id DESC LIMIT 1");
  assert.equal(draftRows.length, 1, 'the draft was not recorded');
  assert.equal(Number(draftRows[0].amount), 250);
  const draftId = draftRows[0].id;
  ok('the draft was recorded as pending and the button went out');

  console.log('47) expenses: the button confirms the save');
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
  assert.equal(confirmed[0].status, 'confirmed', 'the expense was not confirmed');
  ok('confirming moved it from pending to confirmed');

  console.log('48) expenses: the monthly report totals by category');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'log_expense', args: { action: 'log', amount: 100, category: 'food' } }],
  });
  geminiQueue.push({ text: 'Okay.' });
  await processUpdate(say(62, OWNER_CHAT, 'spent 100 on food'));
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
  geminiQueue.push({ text: 'Here is the month report.' });
  await processUpdate(say(64, OWNER_CHAT, 'the month expense report'));
  // The report goes back to the model as a tool result, and the model writes it for the user.
  const { rows: toolRows } = await query(
    "SELECT content FROM messages WHERE role = 'tool' AND tool_name = 'log_expense' ORDER BY id DESC LIMIT 1",
  );
  const reportText = toolRows[0]?.content || '';
  assert.ok(reportText.includes('350'), `the total is not 350 in the report: ${reportText.slice(0, 200)}`);
  assert.ok(reportText.includes('fuel') && reportText.includes('food'), 'the categories are not in the report');
  ok('the report totalled 350 across two categories');

  console.log('49) link reading: a normal page returns text');
  const { readLink } = await import('../src/tools/links.js');
  const page = await readLink('example.com/deal');
  assert.equal(page.ok, true);
  assert.ok(page.text.includes('1200'), 'the text did not come back');
  assert.equal(page.blocked, false);
  ok('the normal link was read');

  console.log('50) link reading: a page behind a sign-in is stated plainly');
  const walled = await readLink('https://example.com/login-wall');
  assert.equal(walled.ok, true);
  assert.equal(walled.blocked, true, 'the walled page was not flagged');
  assert.ok(walled.note.includes('sign-in'));
  ok('the walled page was flagged clearly');

  console.log('51) web search returns results with links');
  const { webSearch, formatSearch } = await import('../src/tools/search.js');
  const found = await webSearch({ query: 'APEX projects on the freelance site', maxResults: 3 });
  assert.equal(found.ok, true);
  assert.equal(found.results.length, 2);
  assert.ok(found.results[0].url.includes('mostaql.com'));
  assert.ok(formatSearch(found).includes('APEX'));
  ok('the search returned results and snippets');

  console.log('52) web search is not visible to a member (the quota sits on the owner account)');
  const { canUseTool } = await import('../src/tools/index.js');
  assert.equal(canUseTool('web_search', { role: 'owner' }), true);
  assert.equal(canUseTool('web_search', { role: 'member' }), false);
  ok('search is for the owner only');

  console.log('53) GitHub Models is the last layer in the chain');
  providerHealthMod.reset();
  geminiQueue.push({ status: 429 }, { status: 429 }, { status: 429 });
  groqFails = 20;
  cfFails = 5;
  geminiQueue.push({ text: 'From GitHub Models' });
  await processUpdate(say(70, OWNER_CHAT, 'what is the news?'));
  groqFails = 0;
  cfFails = 0;
  assert.ok(geminiCalls.some((c) => c.model === 'openai/test-model'), 'GitHub Models was never called');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('From GitHub Models')));
  ok('GitHub Models works as the last fallback');

  console.log('54) memory: "remember that..." is saved and goes into the prompt');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'remember_fact', args: { action: 'remember', fact: 'work starts at 9 in the morning' } }],
  });
  geminiQueue.push({ text: 'Saved it.' });
  await processUpdate(say(80, OWNER_CHAT, 'remember that work starts at 9 in the morning'));
  const { rows: savedFacts } = await query("SELECT fact FROM facts WHERE active = true");
  assert.equal(savedFacts.length, 1, 'the fact was not saved');
  assert.ok(savedFacts[0].fact.includes('9'));

  geminiQueue.push({ text: 'Okay, I remember.' });
  await processUpdate(say(81, OWNER_CHAT, 'remind me what my work hours are'));
  const promptWithFacts = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(promptWithFacts.includes('work starts at'), 'the fact is not in the prompt');
  ok('the fact was saved and showed up in the prompt');

  console.log('55) memory: a fact is updated instead of duplicated');
  geminiQueue.push({
    text: '',
    toolCalls: [{ name: 'remember_fact', args: { action: 'remember', fact: 'work starts at 10 in the morning' } }],
  });
  geminiQueue.push({ text: 'I updated it.' });
  await processUpdate(say(82, OWNER_CHAT, 'remember that work now starts at 10'));
  const { rows: afterUpdate } = await query("SELECT fact, updated_at, created_at FROM facts WHERE active = true");
  assert.equal(afterUpdate.length, 1, 'a new fact was created instead of an update');
  assert.ok(afterUpdate[0].fact.includes('10'), 'the fact was not updated');
  ok('the same fact was updated, not repeated');

  console.log('56) /status: the owner sees the status and the member is refused');
  await processUpdate(say(90, OWNER_CHAT, '/status'));
  const statusText = textsTo(OWNER_CHAT).pop() || '';
  assert.ok(statusText.includes('Rafiq status'), 'there is no status reply');
  assert.ok(statusText.includes('estimates'), 'there is no note that the numbers are estimates');
  assert.ok(statusText.includes('gemini'));
  await processUpdate(say(91, MEMBER_CHAT, '/status'));
  const memberStatus = textsTo(MEMBER_CHAT).pop() || '';
  assert.ok(memberStatus.includes('owner only'), 'the member saw the status');
  ok('/status is for the owner only and carries the estimate note');

  console.log('57) news: the strict filter and duplicate prevention');
  const { checkNews, formatNewsDigest } = await import('../src/news.js');
  const news1 = await checkNews();
  assert.equal(news1.scanned, 4, 'the feed was not read');
  assert.equal(news1.matching, 1, 'the filter is not strict');
  assert.equal(news1.fresh.length, 1, 'the matching item was not recorded');
  const news2 = await checkNews();
  assert.equal(news2.fresh.length, 0, 'the same item was recorded again');
  assert.ok(formatNewsDigest(news1.fresh).includes('Plastic'));
  ok('only one item passed, and duplicates are blocked');

  console.log('58) the sending window: no notifications at night');
  const { inHumanWindow } = await import('../src/quiet.js');
  assert.equal(inHumanWindow(new Date('2026-12-18T23:50:00+02:00')), false, '23:50 went through');
  assert.equal(inHumanWindow(new Date('2026-12-18T01:50:00+02:00')), false, '2 am went through');
  assert.equal(inHumanWindow(new Date('2026-12-18T07:54:00+02:00')), false, 'before 07:55 went through');
  assert.equal(inHumanWindow(new Date('2026-12-18T08:00:00+02:00')), true, '8 AM was rejected');
  assert.equal(inHumanWindow(new Date('2026-12-18T15:00:00+02:00')), true);
  assert.equal(inHumanWindow(new Date('2026-12-18T22:00:00+02:00')), false, '10 PM went through');
  ok('the 07:55 to 22:00 window is right');

  console.log('59) news: gold is kept, daily currency roundups are rejected');
  const { matchesNews } = await import('../src/news.js');
  // Gold is included by the owner's decision: it is sent, as long as it carries a number or a decision.
  assert.equal(matchesNews({ title: 'Gold slips in Egypt.. 21 karat records 5,810 pounds and the ounce is at $3,661', summary: '' }), true);
  assert.equal(matchesNews({ title: 'Plastic raw material prices rise 15% after the dollar climbs', summary: '' }), true);
  // The strict bar: no number and no decision means nothing is sent
  assert.equal(matchesNews({ title: 'Plastic prices rise in the local market during today trading', summary: 'dollar' }), false);
  // A tiny move is rejected even when it carries a number
  assert.equal(matchesNews({ title: 'The dollar rises slightly by 3 piastres against the pound', summary: '' }), false);
  // A central bank decision matters
  assert.equal(matchesNews({ title: 'Central bank holds interest rates at its meeting today', summary: 'decision' }), true);
  // A number in a raw material price matters
  assert.equal(matchesNews({ title: 'Polymer tonne price falls to $1,200', summary: '' }), true);
  // A daily price update is not news even when it carries a number
  assert.equal(matchesNews({ title: 'Latest price update for the US dollar today Friday 18 December 2026 at Egyptian banks', summary: '' }), false);
  assert.equal(matchesNews({ title: 'Live update.. the latest dollar rate against the pound inside Egyptian banks', summary: '' }), false);
  // A minister talking with no decision and no concrete number is not important news
  assert.equal(matchesNews({ title: 'Petroleum minister discusses citizens demands with parliament members', summary: '' }), false);
  // Daily currency bulletins are rejected: they used to flood the voice note
  assert.equal(matchesNews({ title: 'Kuwaiti dinar price today Tuesday 22 December 2026 at the close of trading', summary: '' }), false);
  assert.equal(matchesNews({ title: 'See the dollar rate against the pound at the banks today Tuesday', summary: '' }), false);
  assert.equal(matchesNews({ title: 'Around the clock.. Qatari riyal price today Tuesday 22 December 2026', summary: '' }), false);
  assert.equal(matchesNews({ title: 'The euro slips in mid session today Tuesday 22 December 2026 against the pound', summary: '' }), false);
  // And we never drop a raw material price, gold, or a central bank decision by mistake
  assert.equal(matchesNews({ title: 'Polymer tonne price falls to $1,200', summary: '' }), true, 'a raw material price was dropped by mistake');
  assert.equal(matchesNews({ title: 'Gold slips in Egypt.. 21 karat records 5,810 pounds and the ounce is at $3,661', summary: '' }), true, 'gold was dropped by mistake');
  assert.equal(matchesNews({ title: 'Central bank holds interest rates at its meeting today', summary: 'decision' }), true, 'the central bank decision was dropped');
  ok('gold is kept, daily currency bulletins are rejected, and raw materials stay');

  console.log('60) news: nothing is sent at night, one message every 4 hours');
  const { tickNews } = await import('../src/scheduler.js');
  const { query: q2 } = await import('../src/db.js');
  await q2('DELETE FROM news_items');
  const nightTick = await tickNews(new Date('2026-12-18T02:00:00+02:00'));
  assert.equal(nightTick.deferred, true, 'it sent at night');
  const nightMsgs = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('News for you')).length;
  assert.equal(nightMsgs, 0, 'a news message arrived at night');
  const { rows: stored } = await q2('SELECT id, sent_at FROM news_items');
  assert.ok(stored.length > 0, 'the item was not recorded');
  assert.ok(stored.every((row) => row.sent_at === null), 'an item was marked sent at night');

  const newsVoiceBefore = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  const newsTextBefore = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('News for you')).length;
  const morningTick = await tickNews(new Date('2026-12-18T09:00:00+02:00'));
  assert.ok(!morningTick.deferred, 'the morning tick was deferred');
  const newsVoiceAfter = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  assert.equal(newsVoiceAfter, newsVoiceBefore + 1, 'no news voice note in the morning');
  const newsTextAfter = rawTextsTo(OWNER_CHAT).filter((t) => t.includes('News for you')).length;
  assert.equal(newsTextAfter, newsTextBefore, 'a text message went out with the news voice note');
  await tickNews(new Date('2026-12-18T10:00:00+02:00'));
  assert.equal(
    telegramCalls.filter((c) => c.method === 'sendVoice').length,
    newsVoiceAfter,
    'another news voice note was sent before 4 hours',
  );
  const { rows: sentRows } = await q2('SELECT count(*)::int AS c FROM news_items WHERE sent_at IS NOT NULL');
  assert.ok(sentRows[0].c <= 6, 'more than 6 headlines in the voice note');
  ok('news is one voice note in the morning with no text, and at most 6 headlines');

  console.log('60b) news: most important first, and the length is trimmed to the limit');
  const { rankNews, newsVoiceScript, newsImportance, VOICE_SECONDS_MAX } = await import('../src/news.js');
  const ranked = rankNews([
    { id: 1, title: 'The dollar keeps falling against the pound at the banks today', summary: '' },
    { id: 2, title: 'Central bank holds interest rates at 21.5%', summary: '' },
  ]);
  assert.equal(ranked[0].id, 2, 'the decision item is not first');
  assert.ok(newsImportance(ranked[0]) > newsImportance(ranked[1]), 'the importance score is not working');
  const rankedScript = newsVoiceScript(ranked);
  assert.ok(rankedScript.indexOf('Central bank') < rankedScript.indexOf('dollar'), 'the voice note is not in importance order');
  assert.ok(!rankedScript.includes('http'), 'a link is read out in the voice note');
  const { buildNewsVoiceNote } = await import('../src/scheduler.js');
  const longItems = [1, 2, 3, 4].map((i) => ({
    id: i, title: `News item ${i} on the central bank and a new decision in the market`, summary: '',
  }));
  const longSynth = async (text) => ({ kind: 'voice', buffer: Buffer.from('x'.repeat(2000)), seconds: text.length > 60 ? 300 : 30 });
  const trimmed = await buildNewsVoiceNote(longItems, longSynth);
  assert.equal(trimmed.items.length, 1, 'the time based trim is not working');
  const shortSynth = async () => ({ kind: 'voice', buffer: Buffer.from('x'.repeat(2000)), seconds: 40 });
  const kept = await buildNewsVoiceNote(longItems, shortSynth);
  assert.equal(kept.items.length, 4, 'the short voice note was trimmed for no reason');
  assert.ok(VOICE_SECONDS_MAX <= 90, 'the length limit is over a minute and a half');

  // Trimming happens on a whole word, never mid word
  const { trimToWords, expireOldNews } = await import('../src/news.js');
  assert.equal(trimToWords('one two three four', 9), 'one two', 'trimming is not on a whole word');
  assert.equal(trimToWords('short', 50), 'short', 'the short text was changed');
  const partial = trimToWords('word '.repeat(40), 110);
  assert.ok(!partial.endsWith('wor'), 'a word was cut in the middle');

  // Items older than 48 hours are removed instead of piling up
  await q2("INSERT INTO news_items (link, title, summary, found_at) VALUES ('https://news.example/old1', 'Old news about plastic 15%', '', now() - interval '3 days') ON CONFLICT DO NOTHING");
  const expiredCount = await expireOldNews();
  assert.ok(expiredCount >= 1, 'the old item was not removed');

  // Old stored items the filter now rejects are removed at send time too
  const { pruneRejectedNews } = await import('../src/news.js');
  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/roundup1', 'See the dollar rate against the pound at the banks today Tuesday', '') ON CONFLICT DO NOTHING");
  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/real1', 'Central bank holds interest rates at 21.5%', '') ON CONFLICT DO NOTHING");
  const prunedCount = await pruneRejectedNews();
  assert.ok(prunedCount >= 1, 'the rejected item was not removed from the store');
  const { rows: newsPending } = await q2('SELECT title FROM news_items WHERE sent_at IS NULL');
  assert.ok(!newsPending.some((row) => row.title.includes('against the pound')), 'a currency bulletin is still pending');
  assert.ok(newsPending.some((row) => row.title.includes('Central bank')), 'a real item was removed by mistake');
  ok('the voice note ranks by importance, trims to the limit, and clears old news');

  console.log('61) images: generate and send the image to the user');
  const { imageTool, imageUrl } = await import('../src/tools/images.js');
  const imgUrl = imageUrl('desert at sunset', { width: 512, height: 512 });
  assert.ok(imgUrl.includes('/img/') && imgUrl.includes('width=512'), 'the image URL is wrong');
  const img = await imageTool({ prompt: 'desert at sunset', width: 512, height: 512 }, { id: 1, chat_id: OWNER_CHAT });
  assert.equal(img.ok, true, 'the image was not generated');
  const photoMsg = telegramCalls.filter((c) => c.method === 'sendPhoto').pop();
  assert.ok(photoMsg, 'no sendPhoto went out');
  assert.ok(String(photoMsg.payload.photo).includes('/img/'), 'the image URL was not sent');
  ok('the image was generated and sent as an image, not as text');

  console.log('62) photo receipt: extract the data, confirm before saving');
  const receiptBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  telegramFiles.set('REC1', { path: 'photos/receipt.jpg', bytes: receiptBytes });
  geminiQueue.push({
    text: '',
    toolCalls: [{
      name: 'log_expense',
      args: { action: 'log', amount: 187.5, category: 'maintenance', note: 'Al Nour workshop', spent_at: '2026-12-15' },
    }],
  });
  geminiQueue.push({ text: 'The receipt shows 187.5 for maintenance, confirm if that is right.' });
  await processUpdate(
    withMedia(95, OWNER_CHAT, {
      photo: [{ file_id: 'REC1', file_size: receiptBytes.length }],
      caption: 'this receipt',
    }),
  );
  const { rows: receiptRows } = await query(
    "SELECT amount, category, note, spent_at, status FROM expenses WHERE status = 'pending' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(receiptRows.length, 1, 'the receipt was not recorded');
  assert.equal(Number(receiptRows[0].amount), 187.5);
  assert.equal(receiptRows[0].note, 'Al Nour workshop');
  // The DATE column comes back as local midnight, so we read the local date, not UTC.
  const spentIso = new Date(receiptRows[0].spent_at).toLocaleDateString('sv-SE');
  assert.equal(spentIso, '2026-12-15', `the date was not recorded: ${spentIso}`);
  assert.equal(receiptRows[0].status, 'pending', 'it was saved without confirmation');
  const receiptButtons = telegramCalls.filter((c) => c.method === 'sendMessage' && c.payload.reply_markup).pop();
  assert.ok(receiptButtons, 'the receipt has no confirm button');
  ok('the receipt was read and saved as a draft with its date, waiting for confirmation');

  console.log('63) Excel sheet: numbers and text are read and passed to the model');
  const sheetZip = makeZip([
    {
      name: 'xl/sharedStrings.xml',
      content: `<?xml version="1.0"?><sst><si><t>Item</t></si><si><t>Quantity</t></si><si><t>polyethylene</t></si></sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<?xml version="1.0"?><worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1250</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>naphtha</t></is></c><c r="B3"><v>980.5</v></c></row>
</sheetData></worksheet>`,
    },
  ]);
  telegramFiles.set('SHEET1', { path: 'documents/file_1.xlsx', bytes: sheetZip });
  geminiQueue.push({ text: 'The sheet has 1250 kilos of polyethylene and 980.5 of naphtha.' });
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
  assert.ok(sheetRequest.includes('polyethylene'), 'the shared string was not read');
  assert.ok(sheetRequest.includes('1250'), 'the number was not read');
  assert.ok(sheetRequest.includes('980.5'), 'the decimal number was not read');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('1250')));
  ok('the sheet was unpacked and its numbers and text reached the model');

  console.log('64) rolling summary: built after enough messages and put into the prompt');
  const { maybeUpdateSummary } = await import('../src/summary-rolling.js');
  const { rows: ownerRows } = await query("SELECT id, chat_id FROM users WHERE role = 'owner' LIMIT 1");
  const ownerUser = { id: ownerRows[0].id, chat_id: ownerRows[0].chat_id, role: 'owner', timezone: 'Africa/Cairo' };
  geminiQueue.push({ text: 'Summary: the owner asked for news, expenses and memory.' });
  const sum = await maybeUpdateSummary(ownerUser);
  assert.equal(sum.updated, true, `the summary was not built: ${JSON.stringify(sum)}`);
  const { rows: sumRows } = await query('SELECT summary, covered_until FROM summaries WHERE user_id = $1', [ownerUser.id]);
  assert.ok(sumRows.length === 1 && sumRows[0].summary.includes('owner'));

  geminiQueue.push({ text: 'Okay.' });
  await processUpdate(say(97, OWNER_CHAT, 'remind me what we were doing'));
  const promptWithSummary = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(promptWithSummary.includes('Summary of the earlier conversation'), 'the summary is not in the prompt');
  ok('the summary was built and put into the prompt');

  console.log('65) voice: news arrives as an OGG/Opus voice note in the Achird voice');
  const tts = await import('../src/tts.js');
  assert.equal(tts.parseAudioMime('audio/L16;codec=pcm;rate=22050').rate, 22050);
  assert.equal(tts.parseAudioMime('audio/L16;codec=pcm;rate=22050;channels=2').channels, 2);
  const wav = tts.pcmToWav(Buffer.alloc(480), { rate: 22050, channels: 1 });
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF', 'the WAV header is wrong');
  assert.equal(wav.readUInt32LE(24), 22050, 'the sample rate is not in the WAV header');

  const speech = await tts.synthesizePcm('voice test');
  assert.equal(speech.rate, 16000, 'the sample rate was not read from the Gemini reply');
  assert.equal(speech.model, 'gemini-test-tts-flash', 'it did not pick the tts-flash model');

  const ogg = await tts.pcmToOggOpus(Buffer.alloc(24000 * 2), { rate: 24000, channels: 1 });
  assert.equal(ogg.subarray(0, 4).toString(), 'OggS', 'the conversion is not OGG');
  ok('PCM to OGG/Opus works through ffmpeg-static');

  await q2("INSERT INTO news_items (link, title, summary) VALUES ('https://news.example/voice1', 'Central bank holds the interest rate at 21.5%', '') ON CONFLICT DO NOTHING");
  const voiceTick = await tickNews(new Date('2026-12-18T15:00:00+02:00'));
  assert.ok(!voiceTick.deferred, 'the voice note was deferred');
  const voiceCall = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(voiceCall, 'no voice note went out');
  assert.ok(voiceCall.multipart && voiceCall.bytes > 500, 'the voice note is not a real file');
  const lastTtsCall = geminiCalls.filter((c) => (c.generationConfig?.responseModalities || []).includes('AUDIO')).pop();
  assert.equal(lastTtsCall.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Achird');
  assert.ok(!String(lastTtsCall.contents?.[0]?.parts?.[0]?.text || '').includes('http'), 'the voice note carries a link');
  ok('the news message went out as a voice note in the Achird voice');

  console.log('monjaz: the chat tool adds an item, closes an item, and computes the percent');
  const { monjazTool } = await import('../src/tools/monjaz.js');
  // The first call creates the tables; without it the tool fails on an empty test database.
  await monjazTool({ action: 'list' }, {}).catch(() => {});
  await q2("DELETE FROM monjaz_tasks WHERE id = 'test-monjaz'");
  await q2("INSERT INTO monjaz_tasks (id, title, project, status, owner, owner_key, source) VALUES ('test-monjaz','test task','test project','open','owner','ahmed','snapshot')");
  await q2("INSERT INTO monjaz_items (id, task_id, title, done, position, source) VALUES ('test-monjaz-a','test-monjaz','first item', false, 0, 'manual'), ('test-monjaz-b','test-monjaz','second item', false, 1, 'manual')");
  const mjBefore = await monjazTool({ action: 'list', task: 'test task' }, {});
  assert.equal(mjBefore.tasks?.[0]?.percent, 0, 'the starting percent is not zero');
  const mjUpd = await monjazTool({ action: 'update', task: 'test task', items: [{ title: 'first item', done: true }, { title: 'third item', done: true }] }, {});
  assert.equal(mjUpd.ok, true, 'the monjaz tool returned a failure');
  assert.equal(mjUpd.updated.length, 1, 'the existing item was not closed');
  assert.equal(mjUpd.added.length, 1, 'the new item was not added');
  assert.equal(mjUpd.percent, 67, 'the percent is not computed from the items (2/3)');
  const mjAfter = await monjazTool({ action: 'list', task: 'test task' }, {});
  assert.equal(mjAfter.tasks?.[0]?.done, 2, 'the done count is not 2');
  const mjClose = await monjazTool({ action: 'update', task: 'test task', items: [{ title: 'second item', done: true }] }, {});
  assert.equal(mjClose.percent, 100, 'the percent is not 100 after every item was done');
  assert.equal(mjClose.status, 'closed', 'the task did not close when every item was done');
  await monjazTool({ action: 'update', task: 'test task', items: [{ title: 'first item', done: false }] }, {});
  const { rows: mjTaskRows } = await q2("SELECT status, closed_at FROM monjaz_tasks WHERE id = 'test-monjaz'");
  assert.equal(mjTaskRows[0]?.status, 'open', 'the task did not reopen when an item was reopened');
  assert.equal(mjTaskRows[0]?.closed_at, null, 'closed_at was not cleared when the task reopened');
  await q2("DELETE FROM monjaz_tasks WHERE id = 'test-monjaz'");
  ok('monjaz: the chat tool adds, closes and computes the percent');

  console.log('64) manage: list, edit and cancel reminders and notes with a confirmation');
  const ownerRow = (await q2("SELECT * FROM users WHERE role='owner' LIMIT 1")).rows[0];
  const memberRow = (await q2("SELECT * FROM users WHERE role='member' LIMIT 1")).rows[0];
  assert.ok(memberRow, 'there is no member to test with');
  await q2('DELETE FROM reminders WHERE user_id = ANY($1::int[])', [[ownerRow.id, memberRow.id]]);
  await q2('DELETE FROM notes WHERE user_id = ANY($1::int[])', [[ownerRow.id, memberRow.id]]);
  const ownerRem = (await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'review raw material prices', now() + interval '2 hours') RETURNING id", [ownerRow.id])).rows[0];
  await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'a reminder that belongs to the member', now() + interval '1 hour')", [memberRow.id]);
  const ownerNote = (await q2("INSERT INTO notes (user_id, title, body, slug) VALUES ($1,'plastic prices','ton price 32000','test-note-manage') RETURNING id", [ownerRow.id])).rows[0];

  const ownerList = await runTool('manage', { action: 'list' }, ownerRow);
  assert.ok(ownerList.text.includes('review raw material prices'), 'the owner reminder is not shown');
  assert.ok(!ownerList.text.includes('a reminder that belongs to the member'), 'the owner saw the member reminder');
  const memberList = await runTool('manage', { action: 'list' }, memberRow);
  assert.ok(memberList.text.includes('a reminder that belongs to the member'), 'the member reminder is not shown');
  assert.ok(!memberList.text.includes('review raw material prices'), 'the member saw the owner reminder');
  ok('everyone sees only their own data');

  const steal = await runTool('manage', { action: 'cancel', kind: 'reminder', id: ownerRem.id }, memberRow);
  assert.equal(steal.ok, false, 'the member could touch the owner reminder');

  const edited = await runTool('manage', { action: 'edit', kind: 'reminder', id: ownerRem.id, text: 'review raw material and gold prices', when: '2026-12-19T09:00' }, ownerRow);
  assert.equal(edited.ok, true, edited.error);
  assert.ok(edited.text.includes('gold'), 'the edit is not shown');

  const askCancel = await runTool('manage', { action: 'cancel', kind: 'reminder', id: ownerRem.id }, ownerRow);
  assert.equal(askCancel.ok, true, askCancel.error);
  const confirmMsg = telegramCalls.filter((c) => c.method === 'sendMessage' && c.payload?.reply_markup).pop();
  assert.ok(confirmMsg, 'no confirmation button was sent');
  assert.ok(JSON.stringify(confirmMsg.payload.reply_markup).includes('mg:del:reminder:'), 'the cancel button is wrong');
  const stillPending = await q2('SELECT status FROM reminders WHERE id = $1', [ownerRem.id]);
  assert.equal(stillPending.rows[0].status, 'pending', 'it was canceled before the confirmation');

  await processUpdate({
    update_id: 5551,
    callback_query: { id: 'cb-manage-1', data: `mg:del:reminder:${ownerRem.id}`, from: { first_name: 'Owner' }, message: { message_id: 900, chat: { id: Number(OWNER_CHAT) } } },
  });
  const afterCancel = await q2('SELECT status FROM reminders WHERE id = $1', [ownerRem.id]);
  assert.equal(afterCancel.rows[0].status, 'canceled', 'the confirmation did not run');

  const askDelete = await runTool('manage', { action: 'cancel', kind: 'note', id: ownerNote.id }, ownerRow);
  assert.equal(askDelete.ok, true, askDelete.error);
  const noteBefore = await q2('SELECT 1 FROM notes WHERE id = $1', [ownerNote.id]);
  assert.equal(noteBefore.rows.length, 1, 'the note was deleted before the confirmation');
  await processUpdate({
    update_id: 5552,
    callback_query: { id: 'cb-manage-2', data: `mg:del:note:${ownerNote.id}`, from: { first_name: 'Owner' }, message: { message_id: 901, chat: { id: Number(OWNER_CHAT) } } },
  });
  const noteAfter = await q2('SELECT 1 FROM notes WHERE id = $1', [ownerNote.id]);
  assert.equal(noteAfter.rows.length, 0, 'the note was not deleted after the confirmation');
  ok('cancel and delete wait for the confirmation button, then run');

  console.log('65) semantic memory: text chunking, the embedding call, and no pgvector does not break anything');
  const mem = await import('../src/memory.js');
  mem.resetMemoryState();
  assert.equal(mem.chunkText('   ').length, 0);
  assert.deepEqual(mem.chunkText('short text'), ['short text']);
  const longText = 'x'.repeat(1600);
  assert.equal(mem.chunkText(longText).length, 3, 'the chunking is wrong');

  const vec = await mem.embedText('plastic prices today');
  assert.equal(vec.length, 768, 'the embedding dimensions are wrong');
  const lastEmbed = geminiCalls.filter((c) => c.outputDimensionality).pop();
  assert.equal(lastEmbed.outputDimensionality, 768);
  assert.equal(lastEmbed.model, 'models/gemini-embedding-test');
  ok('the embedding is sent with 768 dimensions and a discovered model');

  // The test database has no pgvector: it must come back empty without throwing.
  assert.equal(await mem.vectorAvailable(), false);
  assert.deepEqual(await mem.searchMemory(ownerRow.id, 'plastic prices'), []);
  assert.equal(await mem.indexChunk({ userId: ownerRow.id, source: 'note', refId: '1', content: 'test' }), false);
  assert.equal(mem.memoryBlock([]), '');
  assert.deepEqual(await mem.backfillUser(ownerRow.id), { indexed: 0, skipped: 'no pgvector' });
  ok('a missing pgvector is handled quietly');

  console.log('66) quotas: a daily counter per user, and the owner is exempt');
  const usageMod = await import('../src/usage.js');
  const { runAgent } = await import('../src/agent.js');
  await q2('DELETE FROM usage_daily');
  assert.equal(usageMod.limitFor('messages', ownerRow), Infinity, 'the owner is not exempt');
  const memberLimit = usageMod.limitFor('messages', memberRow);
  assert.ok(Number.isFinite(memberLimit) && memberLimit > 0, 'the member has no limit');

  await usageMod.recordUsage(memberRow.id, 'messages', 'Africa/Cairo');
  const afterOne = await usageMod.usageToday(memberRow.id, 'Africa/Cairo');
  assert.equal(afterOne.messages, 1, 'the counter did not increase');

  await q2('UPDATE usage_daily SET messages = $2 WHERE user_id = $1', [memberRow.id, memberLimit]);
  const over = await usageMod.checkQuota(memberRow, 'messages', 'Africa/Cairo');
  assert.equal(over.allowed, false, 'the quota was not stopped');
  assert.ok(over.message.includes('limit is used up'), 'the quota message is not clear');

  const callsBefore = geminiCalls.length;
  const blockedReply = await runAgent({ user: memberRow, text: 'quota test' });
  assert.ok(blockedReply.includes('limit is used up'), 'the agent did not return the quota message');
  assert.equal(geminiCalls.length, callsBefore, 'the model was called even though the quota was used up');

  // The owner gets through even when far past the member limit.
  await q2(
    `INSERT INTO usage_daily (user_id, day, messages, searches, images, videos)
     VALUES ($1, (now() AT TIME ZONE 'Africa/Cairo')::date, 5000, 5000, 5000, 5000)
     ON CONFLICT (user_id, day) DO UPDATE SET messages = 5000, searches = 5000, images = 5000, videos = 5000`,
    [ownerRow.id],
  );
  const ownerOver = await usageMod.checkQuota(ownerRow, 'messages');
  assert.equal(ownerOver.allowed, true, 'the owner was limited even though they own the account');

  await q2('UPDATE usage_daily SET searches = 0 WHERE user_id = $1', [ownerRow.id]);
  await runTool('web_search', { query: 'plastic price today' }, ownerRow);
  const ownerUsage = await usageMod.usageToday(ownerRow.id, 'Africa/Cairo');
  assert.equal(ownerUsage.searches, 1, 'the search was not counted');

  const ownerUsageAction = await runTool('members', { action: 'usage' }, ownerRow);
  assert.equal(ownerUsageAction.ok, true, ownerUsageAction.error);
  assert.ok(ownerUsageAction.text.includes('Usage today'), 'the usage report is not shown to the owner');
  const memberUsageAction = await runTool('members', { action: 'usage' }, memberRow);
  assert.equal(memberUsageAction.ok, false, 'the member could see everyone usage');

  const ownerErrors = await runTool('members', { action: 'errors' }, ownerRow);
  assert.equal(ownerErrors.ok, true, ownerErrors.error);

  const report = await usageMod.usageReport('Africa/Cairo');
  const ownerLine = report.find((row) => row.id === ownerRow.id);
  assert.ok(ownerLine && ownerLine.searches >= 1, 'the usage report does not include the owner');
  ok('daily quotas per user, the owner is exempt, and usage is counted');
  await q2('UPDATE usage_daily SET messages = 0 WHERE user_id = $1', [memberRow.id]);

  console.log('67) members: a first-time welcome, and suspend, restore and remove from the owner');
  await q2("DELETE FROM users WHERE role = 'member'");
  const memberTextsBefore = rawTextsTo(MEMBER_CHAT).length;
  await processUpdate(say(7001, MEMBER_CHAT, '/start invite-abc'));
  const welcome = rawTextsTo(MEMBER_CHAT).slice(memberTextsBefore).join('\n');
  assert.ok(welcome.includes('Rafiq') && welcome.includes('Reminders'), 'the welcome message is wrong');
  const newMember = (await q2("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.ok(newMember, 'the member was not created');

  const memberView = await runTool('members', { action: 'list' }, newMember);
  assert.equal(memberView.ok, false, 'the member could see the member list');

  const ownerView = await runTool('members', { action: 'list' }, ownerRow);
  assert.equal(ownerView.ok, true, ownerView.error);
  assert.ok(ownerView.text.includes(String(newMember.id)), 'the member is not shown to the owner');

  const suspended = await runTool('members', { action: 'suspend', id: newMember.id }, ownerRow);
  assert.equal(suspended.ok, true, suspended.error);
  const blockedMember = await processUpdate(say(7002, MEMBER_CHAT, 'are you there?'));
  assert.equal(blockedMember.replied, 'blocked', 'a suspended member could still send');

  const activated = await runTool('members', { action: 'activate', id: newMember.id }, ownerRow);
  assert.equal(activated.ok, true, activated.error);
  geminiQueue.push({ text: 'Yes, I am here.' });
  const backAgain = await processUpdate(say(7003, MEMBER_CHAT, 'are you there?'));
  assert.ok(!backAgain.ignored, 'the member was not restored');

  const askRemove = await runTool('members', { action: 'remove', id: newMember.id }, ownerRow);
  assert.equal(askRemove.ok, true, askRemove.error);
  const stillActive = await q2('SELECT status FROM users WHERE id = $1', [newMember.id]);
  assert.equal(stillActive.rows[0].status, 'active', 'it was removed before the confirmation');
  await processUpdate({
    update_id: 7004,
    callback_query: { id: 'cb-member-1', data: `mb:rm:${newMember.id}`, from: { first_name: 'Owner' }, message: { message_id: 950, chat: { id: Number(OWNER_CHAT) } } },
  });
  const removed = await q2('SELECT status FROM users WHERE id = $1', [newMember.id]);
  assert.equal(removed.rows[0].status, 'removed', 'the removal did not run');
  const afterRemove = await processUpdate(say(7005, MEMBER_CHAT, 'are you there?'));
  assert.equal(afterRemove.replied, 'blocked', 'a removed member still gets in');
  ok('welcome, suspend, restore and remove all work');

  console.log('68) isolation: no user can touch another user data by any id');
  const member2 = (await q2("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC LIMIT 1")).rows[0]
    || (await q2("INSERT INTO users (chat_id, display_name, role) VALUES ('9999','second member','member') RETURNING *")).rows[0];
  const mReminder = (await q2("INSERT INTO reminders (user_id, text, due_at) VALUES ($1,'member reminder', now() + interval '3 hours') RETURNING id", [member2.id])).rows[0];
  const mNote = (await q2("INSERT INTO notes (user_id, title, body, slug) VALUES ($1,'member note','secret','test-note-iso') RETURNING id", [member2.id])).rows[0];
  const mExpense = (await q2("INSERT INTO expenses (user_id, amount, category, status) VALUES ($1, 100, 'other', 'pending') RETURNING id", [member2.id])).rows[0];

  // The owner cannot touch a member's data through the manage tool either.
  const crossCancel = await runTool('manage', { action: 'cancel', kind: 'reminder', id: mReminder.id }, ownerRow);
  assert.equal(crossCancel.ok, false, 'the owner could cancel a member reminder through the manage tool');
  const crossNote = await runTool('manage', { action: 'edit', kind: 'note', id: mNote.id, body: 'changed' }, ownerRow);
  assert.equal(crossNote.ok, false, 'the owner could edit a member note');
  const stillThere = await q2('SELECT status FROM reminders WHERE id = $1', [mReminder.id]);
  assert.equal(stillThere.rows[0].status, 'pending', 'the member reminder changed');
  const noteIntact = await q2('SELECT body FROM notes WHERE id = $1', [mNote.id]);
  assert.equal(noteIntact.rows[0].body, 'secret', 'the member note changed');

  // The expense button: pressed from the owner chat on a member expense, it must not run.
  await processUpdate({
    update_id: 7101,
    callback_query: { id: 'cb-iso-1', data: `exp:ok:${mExpense.id}`, from: { first_name: 'Owner' }, message: { message_id: 960, chat: { id: Number(OWNER_CHAT) } } },
  });
  const expIntact = await q2('SELECT status FROM expenses WHERE id = $1', [mExpense.id]);
  assert.equal(expIntact.rows[0].status, 'pending', 'a member expense was confirmed from the owner chat');

  // A member cannot use the members tool or suspend anyone.
  const memberSuspend = await runTool('members', { action: 'suspend', id: ownerRow.id }, member2);
  assert.equal(memberSuspend.ok, false, 'a member could suspend the owner');

  // And memory search is per user.
  const memIso = await mem.searchMemory(member2.id, 'plastic price');
  assert.ok(Array.isArray(memIso) && memIso.length === 0, 'memory returned something for another user');
  ok('isolation between users holds on every path that takes an id');

  console.log('69) a daily backup is sent to the owner once');
  const { buildBackup } = await import('../src/backup.js');
  const { tickBackup } = await import('../src/scheduler.js');
  await q2('DELETE FROM backups');
  const dump = await buildBackup(new Date('2026-12-18T03:35:00+02:00'));
  assert.ok(dump.tables.users.length >= 1, 'the backup has no users');
  assert.ok(Array.isArray(dump.tables.notes) && Array.isArray(dump.tables.reminders), 'tables are missing');
  assert.ok(!JSON.stringify(dump).includes('RF_'), 'the backup contains secrets');

  const beforeDocs = telegramCalls.filter((c) => c.method === 'sendDocument').length;
  const sentBackup = await tickBackup(new Date('2026-12-18T03:35:00+02:00'));
  assert.equal(sentBackup.sent, true, JSON.stringify(sentBackup));
  const docCall = telegramCalls.filter((c) => c.method === 'sendDocument').pop();
  assert.ok(docCall && docCall.multipart && docCall.bytes > 50, 'the backup file was not sent');
  assert.equal(telegramCalls.filter((c) => c.method === 'sendDocument').length, beforeDocs + 1);

  const again = await tickBackup(new Date('2026-12-18T09:00:00+02:00'));
  assert.equal(again.skipped, 'already today', 'two backups went out in one day');
  const beforeTime = await tickBackup(new Date('2026-12-19T02:00:00+02:00'));
  assert.equal(beforeTime.skipped, 'not yet', 'it sent before its time');
  ok('the daily backup is sent once and records the day');

  console.log('70) web: scrypt passwords, signed sessions, attempt limits, and token setup');
  const auth = await import('../src/web/auth.js');
  const { webRoutes } = await import('../src/routes/web.js');
  const { Readable } = await import('node:stream');

  // The minimum is 8 characters: 7 is rejected and 8 passes.
  let shortRejected = false;
  try { await auth.hashPassword('short12'); } catch { shortRejected = true; }
  assert.equal(shortRejected, true, 'a 7 character password was accepted');
  const eightOk = await auth.hashPassword('eight123');
  assert.equal(await auth.verifyPassword('eight123', eightOk), true);

  const hash = await auth.hashPassword('strong-pass-123');
  assert.ok(hash.startsWith('scrypt$'), 'the hash is not scrypt');
  assert.ok(!hash.includes('strong-pass-123'), 'the password appears in the hash');
  assert.equal(await auth.verifyPassword('strong-pass-123', hash), true);
  assert.equal(await auth.verifyPassword('wrong-one', hash), false);

  const token = await auth.createSession(ownerRow.id);
  assert.ok(token.includes('.'), 'the session is not signed');
  assert.equal((await auth.readSession(token)).userId, ownerRow.id);
  const tampered = `${token.slice(0, -2)}xx`;
  assert.equal(await auth.readSession(tampered), null, 'a tampered session was accepted');
  assert.equal(await auth.readSession(await auth.createSession(ownerRow.id, Date.now() - 40 * 24 * 3600 * 1000)), null, 'an expired session was accepted');

  const setup = await auth.createSetupToken(member2.id);
  assert.equal(await auth.consumeSetupToken(setup.token), member2.id);
  assert.equal(await auth.consumeSetupToken(setup.token), null, 'the token worked twice');

  await q2("DELETE FROM login_attempts");
  for (let i = 0; i < auth.MAX_ATTEMPTS; i += 1) await auth.recordAttempt('ahmed', '1.2.3.4');
  assert.equal(await auth.tooManyAttempts('ahmed', '1.2.3.4'), true, 'the attempt limit is not working');
  await auth.clearAttempts('ahmed');
  assert.equal(await auth.tooManyAttempts('ahmed', '1.2.3.4'), false);

  // The full path through the routes: set a password, a wrong login, a right login, then a protected page.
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
  assert.equal(loginRes.status, 200, 'the login page does not open');

  const setupToken2 = await auth.createSetupToken(ownerRow.id);
  const setupRes = fakeRes();
  await find('POST', '/setup').handler(
    fakeReq(new URLSearchParams({ token: setupToken2.token, password: 'long-password-123', confirm: 'long-password-123' }).toString(), { 'content-type': 'application/x-www-form-urlencoded' }),
    setupRes,
  );
  assert.equal(setupRes.status, 303, 'setting the password did not redirect');

  const wrongRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: ownerRow.display_name || 'Test', password: 'totally-wrong-123' }).toString()),
    wrongRes,
  );
  assert.equal(wrongRes.status, 401, 'a wrong password was accepted');

  // The owner's fixed username with an extra @ at the end must still sign in.
  await q2("UPDATE users SET web_username = 'owner_test' WHERE id = $1", [ownerRow.id]);
  const aliasRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'owner_test@', password: 'long-password-123' }).toString()),
    aliasRes,
  );
  assert.equal(aliasRes.status, 303, 'signing in with the fixed username failed');

  const okRes = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: ownerRow.display_name || 'Test', password: 'long-password-123' }).toString()),
    okRes,
  );
  assert.equal(okRes.status, 303, 'a correct login did not redirect');
  assert.equal(okRes.headers.location, '/web/chat', 'login does not land on the chat');
  const cookie = String(okRes.headers['set-cookie'] || '');
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax') && cookie.includes('Secure'), 'the cookie is wrong');

  // The chat is the home page now, and the dashboard moved to /web/home.
  const homeRes = fakeRes();
  await find('GET', '/web').handler(fakeReq('', { cookie: cookie.split(';')[0] }), homeRes, new URL('http://x/web'));
  assert.equal(homeRes.status, 303, '/web does not redirect to the chat');
  assert.equal(homeRes.headers.location, '/web/chat', '/web redirects to the wrong place');
  const dashRes = fakeRes();
  await find('GET', '/web/home').handler(fakeReq('', { cookie: cookie.split(';')[0] }), dashRes, new URL('http://x/web/home'));
  assert.equal(dashRes.status, 200, 'the dashboard does not open with a valid session');
  // The interface is English only now, so an Arabic cookie must fall back to English.
  assert.ok(dashRes.body.includes('Hello'), 'the dashboard has no greeting');
  assert.ok(dashRes.body.includes('/web/notes') && dashRes.body.includes('/web/admin'), 'the links are not shown in the dashboard');
  assert.ok(dashRes.body.includes('Your usage today'), 'usage is not shown in the dashboard');
  const arabicDash = fakeRes();
  await find('GET', '/web/home').handler(
    fakeReq('', { cookie: `${cookie.split(';')[0]}; rafiq_lang=ar` }),
    arabicDash,
    new URL('http://x/web/home'),
  );
  assert.ok(arabicDash.body.includes('Hello') && !/[\u0600-\u06FF]/.test(arabicDash.body), 'an Arabic cookie did not fall back to English');
  const anonRes = fakeRes();
  await find('GET', '/web').handler(fakeReq('', {}), anonRes, new URL('http://x/web'));
  assert.equal(anonRes.status, 303, 'a protected page opened without a session');
  ok('auth: scrypt, a signed session, an attempt limit, and a one-time setup token');

  console.log('71) web: Google sign-in with an explicit allowlist');
  const google = await import('../src/web/google.js');
  assert.equal(google.googleEnabled(), true);
  const state = await google.createState();
  const authUrl = google.buildAuthUrl(state);
  assert.ok(authUrl.includes('client_id=test-client-id') && authUrl.includes(`state=${state}`), 'the Google URL is incomplete');
  assert.ok(authUrl.includes('scope=openid+email+profile') || authUrl.includes('scope=openid%20email%20profile'));

  const badStateRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    badStateRes,
    new URL('http://x/auth/google/callback?state=ghost&code=abc'),
  );
  assert.equal(badStateRes.status, 400, 'a wrong state was accepted');

  const state2 = await google.createState();
  const cbRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    cbRes,
    new URL(`http://x/auth/google/callback?state=${state2}&code=abc`),
  );
  assert.equal(cbRes.status, 303, `Google sign-in failed: ${cbRes.status}`);
  const googleCookie = String(cbRes.headers['set-cookie'] || '');
  assert.ok(googleCookie.includes('HttpOnly'), 'the Google cookie is wrong');
  const googleSession = await auth.readSession(decodeURIComponent(googleCookie.split(';')[0].split('=')[1]));
  assert.equal(googleSession.userId, ownerRow.id, 'the Google session is not the owner');

  // The same state must not work twice.
  const replayRes = fakeRes();
  await find('GET', '/auth/google/callback').handler(
    fakeReq('', {}),
    replayRes,
    new URL(`http://x/auth/google/callback?state=${state2}&code=abc`),
  );
  assert.equal(replayRes.status, 400, 'the state worked twice');
  ok('Google sign-in: a one-time state and only allowlisted emails');

  console.log('72) protected pages: a session, CSRF, and an owner-only admin page');
  const ownerSession = await auth.createSession(ownerRow.id);
  const sessionCookieHeader = `rafiq_session=${encodeURIComponent(ownerSession)}`;
  const notesRes = fakeRes();
  await find('GET', '/web/notes').handler(fakeReq('', { cookie: sessionCookieHeader }), notesRes, new URL('http://x/web/notes'));
  assert.equal(notesRes.status, 200, 'the notes page does not open');
  const csrfSet = String(notesRes.headers['set-cookie'] || '');
  const csrfValue = decodeURIComponent(csrfSet.split(';')[0].split('=')[1] || '');
  assert.ok(csrfValue.length > 10, 'the CSRF cookie is not set');

  const noCsrfRes = fakeRes();
  await find('POST', '/web/notes/new').handler(
    fakeReq(new URLSearchParams({ title: 'no protection', body: 'x' }).toString(), { cookie: sessionCookieHeader }),
    noCsrfRes,
  );
  assert.equal(noCsrfRes.status, 400, 'a POST without a token was accepted');

  const withCookies = `${sessionCookieHeader}; rafiq_csrf=${encodeURIComponent(csrfValue)}`;
  const newNoteRes = fakeRes();
  await find('POST', '/web/notes/new').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue, title: 'web note', body: 'from the page' }).toString(), { cookie: withCookies }),
    newNoteRes,
  );
  assert.equal(newNoteRes.status, 303, 'creating a note from the web failed');
  const webNote = await q2("SELECT id, body FROM notes WHERE user_id = $1 AND title = 'web note'", [ownerRow.id]);
  assert.equal(webNote.rows.length, 1, 'the note was not saved');

  geminiQueue.push({ text: 'A reply from the web page.' });
  const chatPostRes = fakeRes();
  await find('POST', '/web/chat').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue, text: 'a message from the web' }).toString(), { cookie: withCookies }),
    chatPostRes,
  );
  assert.equal(chatPostRes.status, 303, 'sending a message from the web failed');
  const chatRes = fakeRes();
  await find('GET', '/web/chat').handler(fakeReq('', { cookie: sessionCookieHeader }), chatRes, new URL('http://x/web/chat'));
  assert.ok(chatRes.body.includes('A reply from the web page'), 'the reply is not shown in the chat');

  await q2("UPDATE users SET status = 'active' WHERE id = $1", [member2.id]);
  const memberSession = await auth.createSession(member2.id);
  const memberAdminRes = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(memberSession)}` }),
    memberAdminRes,
    new URL('http://x/web/admin'),
  );
  assert.equal(memberAdminRes.status, 404, 'a member reached the admin page');

  const ownerAdminRes = fakeRes();
  await find('GET', '/web/admin').handler(fakeReq('', { cookie: sessionCookieHeader }), ownerAdminRes, new URL('http://x/web/admin'));
  assert.equal(ownerAdminRes.status, 200, 'the admin page does not open for the owner');

  const memberStatusRes = fakeRes();
  await find('GET', '/web/status').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(memberSession)}` }),
    memberStatusRes,
    new URL('http://x/web/status'),
  );
  assert.equal(memberStatusRes.status, 404, 'a member saw the status page');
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
  assert.match(arStatus.body, /Technical details/);
  ok('the status page shows the cards and the technical details to the owner only');


  // The public /health reveals no providers and no numbers.
  const { healthRoutes } = await import('../src/routes/health.js');
  const publicHealth = healthRoutes.find((r) => r.path === '/health');
  const healthRes = fakeRes();
  await publicHealth.handler(fakeReq('', {}), healthRes);
  const healthBody = JSON.parse(healthRes.body);
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.models, undefined, '/health reveals the providers');

  // The root: a guest gets a small reply, a signed-in user goes to the chat.
  const rootRoute = healthRoutes.find((r) => r.path === '/');
  const guestRoot = fakeRes();
  await rootRoute.handler(fakeReq('', {}), guestRoot);
  assert.equal(guestRoot.status, 200, 'the root is not 200 for a guest');
  const sessionRoot = fakeRes();
  await rootRoute.handler(fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }), sessionRoot);
  assert.equal(sessionRoot.status, 303, 'the root does not send a signed-in user to the chat');
  assert.equal(sessionRoot.headers.location, '/web/chat');
  assert.equal(healthBody.counts, undefined, '/health reveals numbers');
  const detailsRoute = healthRoutes.find((r) => r.path === '/health/details');
  const detailsRes = fakeRes();
  await detailsRoute.handler(fakeReq('', {}), detailsRes);
  assert.equal(detailsRes.status, 404, 'the details are open without a token');
  assert.ok(ownerAdminRes.body.includes('Usage today'), 'the admin page is incomplete');
  assert.ok(ownerAdminRes.body.includes('Latest messages'), 'the latest messages section is missing');
  assert.ok(ownerAdminRes.body.includes('Test voice generation'), 'the test voice button is missing');
  ok('the protected pages work with CSRF and the admin page is owner only');

  console.log('73) code editing: allowed files only, and a PR without merging');
  const selfedit = await import('../src/selfedit.js');
  assert.equal(selfedit.checkPath('src/tools/notes.js').ok, true);
  assert.equal(selfedit.checkPath('src/web/app.js').ok, true);
  assert.equal(selfedit.checkPath('test/extra/new.mjs').ok, true);
  assert.equal(selfedit.checkPath('src/config.js').ok, false, 'config.js is allowed!');
  assert.equal(selfedit.checkPath('src/web/auth.js').ok, false, 'auth.js is allowed!');
  assert.equal(selfedit.checkPath('src/routes/web.js').ok, false, 'routes are allowed!');
  assert.equal(selfedit.checkPath('db/schema.sql').ok, false, 'the schema is allowed!');
  assert.equal(selfedit.checkPath('test/smoke.mjs').ok, false, 'the tests are allowed!');
  assert.equal(selfedit.checkPath('package.json').ok, false, 'package.json is allowed!');

  const tooMany = selfedit.checkChange([
    { path: 'src/news.js', content: 'a' },
    { path: 'src/jobs.js', content: 'b' },
    { path: 'src/status.js', content: 'c' },
  ]);
  assert.equal(tooMany.ok, false, '3 files got through');
  const tooBig = selfedit.checkChange([{ path: 'src/news.js', content: 'x\n'.repeat(400) }]);
  assert.equal(tooBig.ok, false, 'a huge change got through');

  const memberEdit = await selfedit.proposeChange({
    user: member2,
    summary: 'a member attempt',
    files: [{ path: 'src/news.js', content: '// x' }],
  });
  assert.equal(memberEdit.ok, false, 'a member could edit the code');

  const forbiddenEdit = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'a security file attempt',
    files: [{ path: 'src/web/auth.js', content: '// x' }],
  });
  assert.equal(forbiddenEdit.ok, false, 'a change to a security file got through');

  const realEdit = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'a test change',
    files: [{ path: 'src/status.js', content: '// a test change\nexport async function buildStatus() { return \'ok\'; }\n' }],
  });
  assert.equal(realEdit.ok, true, realEdit.error);
  assert.ok(Number(realEdit.pr_number) > 0, 'there is no PR');
  assert.equal(realEdit.branch.startsWith('rafiq/'), true, 'the branch is not under rafiq/');
  const editRow = await q2('SELECT status, pr_number FROM self_edits WHERE id = $1', [realEdit.id]);
  assert.equal(editRow.rows[0].status, 'pr_open', 'the edit status is wrong');
  ok('code editing: allowed paths, size limits, and a PR without merging');

  console.log('74) the test gate: no merge without passing tests');
  const gate = await import('../src/selfedit-gate.js');
  assert.equal(gate.parseResult('some output ... All tests passed (75)\n').ok, true);
  assert.equal(gate.parseResult('some output ... All tests passed (75)').count, 75);
  assert.equal(gate.parseResult('failed').ok, false);
  assert.equal(gate.gateConfigured(), true, 'the gate is not configured');

  // A branch that does not exist: the gate must refuse quietly, not throw.
  const gateRun = await gate.runGate({ branch: 'rafiq/does-not-exist-test' });
  assert.equal(gateRun.ok, false, 'the gate passed on a branch that does not exist');
  assert.ok(gateRun.error || gateRun.tail, 'there is no clear reason for the refusal');

  const memberMerge = await selfedit.mergeEdit({ user: member2, id: realEdit.id });
  assert.equal(memberMerge.ok, false, 'a member could merge');
  const failedGateMerge = await selfedit.mergeEdit({ user: ownerRow, id: realEdit.id });
  assert.equal(failedGateMerge.ok, false, 'a merge went through without passing tests');
  assert.ok(String(failedGateMerge.error).includes('tests did not pass'), 'the refusal message is not clear');
  // The gate refused, so the edit closes as failed instead of staying open and blocking the next loop.
  const stillOpen = await q2('SELECT status FROM self_edits WHERE id = $1', [realEdit.id]);
  assert.equal(stillOpen.rows[0].status, 'failed', 'the edit was merged without passing tests');
  ok('the gate blocks the merge until the tests pass');

  console.log('75) voice from the chat: the send_voice tool sends a real voice note');
  const voiceResult = await runTool('send_voice', { text: 'Hello owner, this is a voice note from Rafiq.' }, ownerRow);
  assert.equal(voiceResult.ok, true, voiceResult.error);
  assert.equal(voiceResult.kind, 'voice', 'the audio is not OGG');
  const voiceMsg = telegramCalls.filter((c) => c.method === 'sendVoice').pop();
  assert.ok(voiceMsg && voiceMsg.multipart && voiceMsg.bytes > 500, 'the voice note was not sent as a file');
  const emptyVoice = await runTool('send_voice', { text: '' }, ownerRow);
  assert.equal(emptyVoice.ok, false, 'empty text was sent');
  ok('the voice tool sends an OGG/Opus voice note');

  console.log('76) memory: keyword recall when the semantic search comes back empty');
  await q2(
    "INSERT INTO messages (user_id, role, content) VALUES ($1,'user','we talked about plastic prices at the October factory')",
    [ownerRow.id],
  );
  const keywordHits = await mem.keywordRecall(ownerRow.id, 'do you remember our talk about plastic?');
  assert.ok(keywordHits.length >= 1, 'keyword recall found nothing');
  assert.ok(keywordHits[0].content.includes('plastic'));
  const mixed = await mem.recallMemory(ownerRow.id, 'do you remember our talk about plastic?');
  assert.ok(mixed.length >= 1, 'recallMemory came back empty');
  assert.equal(mem.memoryBlock(mixed).includes('plastic'), true, 'the block does not carry the memory');
  ok('memory falls back to keywords when the semantic search fails');

  console.log('77) the voice self test: ffmpeg and the TTS model');
  const ttsMod = await import('../src/tts.js');
  const selftest = await ttsMod.ttsSelfTest();
  assert.equal(selftest.ffmpeg, true, `ffmpeg is not working: ${selftest.error}`);
  assert.equal(selftest.model, 'gemini-test-tts-flash', 'the TTS model was not found');
  ok('the voice self test works');

  console.log('78) location: a pin and a live location arrive and are stored');
  await processUpdate({
    update_id: 7801,
    message: { message_id: 7801, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, location: { latitude: 30.0444, longitude: 31.2357, horizontal_accuracy: 12 } },
  });
  const loc = await q2('SELECT lat, lon, accuracy_m FROM user_locations WHERE user_id = $1', [ownerRow.id]);
  assert.equal(loc.rows.length, 1, 'the location was not stored');
  assert.ok(Math.abs(Number(loc.rows[0].lat) - 30.0444) < 0.001, 'the coordinates are wrong');

  // A live location arrives as an edited_message and updates the same row
  await processUpdate({
    update_id: 7802,
    edited_message: { message_id: 7801, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, location: { latitude: 30.05, longitude: 31.24, live_period: 3600 } },
  });
  const liveLoc = await q2('SELECT lat, live FROM user_locations WHERE user_id = $1', [ownerRow.id]);
  assert.ok(Math.abs(Number(liveLoc.rows[0].lat) - 30.05) < 0.001, 'the live location did not update');
  assert.equal(liveLoc.rows[0].live, true, 'live is not recorded');
  ok('the location and the live location are stored and updated');

  console.log('79) files: send_file with allowed extensions, a size limit and a safe path');
  const files = await import('../src/tools/files.js');
  assert.equal(files.checkExtension('notes.md').ok, true);
  assert.equal(files.checkExtension('report.pdf').ok, true);
  assert.equal(files.checkExtension('script.sh').ok, false, 'sh is allowed!');
  assert.equal(files.checkExtension('app.exe').ok, false, 'exe is allowed!');
  assert.equal(files.checkExtension('x.apk').ok, false, 'apk is allowed!');
  assert.equal(files.checkExtension('page.html').ok, false, 'html is allowed!');

  const sentFile = await runTool('send_file', { name: 'my-notes.md', content: '# notes\nline' }, ownerRow);
  assert.equal(sentFile.ok, true, sentFile.error);
  const docMsg = telegramCalls.filter((c) => c.method === 'sendDocument').pop();
  assert.ok(docMsg && docMsg.multipart && docMsg.bytes > 20, 'the file was not sent');

  const badFile = await runTool('send_file', { name: 'evil.sh', content: 'rm -rf /' }, ownerRow);
  assert.equal(badFile.ok, false, 'an sh file was sent');

  // A path outside the outbox is refused even when it exists.
  const outside = await runTool('send_file', { name: 'x.txt', path: '/etc/hostname' }, ownerRow);
  assert.equal(outside.ok, false, 'a file from outside the outbox was sent');
  assert.ok(String(outside.error).includes('temporary') || String(outside.error).includes('does not exist'), 'the refusal reason is not clear');
  ok('send_file is bounded by extension, size and path');
  assert.equal(files.MAX_BYTES, 45 * 1024 * 1024);

  console.log('80) identity: static files, share tags, and UI files open to editing');
  const staticCss = webRoutes.find((r) => r.path === '/static/rafiq.css');
  assert.ok(staticCss, 'the CSS route is missing');
  const cssRes = fakeRes();
  await staticCss.handler(fakeReq('', {}), cssRes, new URL('http://x/static/rafiq.css'));
  assert.equal(cssRes.status, 200, 'the CSS does not load');
  assert.equal(String(cssRes.headers['content-type']).includes('text/css'), true, 'the CSS content type is wrong');
  assert.ok(String(cssRes.body).includes('--brand-500'), 'the CSS has no brand tokens');

  // Every image the pages and the manifest point at must really be in the repo, not only the share image.
  for (const iconPath of ['/static/og.png', '/static/icon-192.png', '/static/icon-512.png', '/static/icon-512-maskable.png', '/static/icon-1024.png', '/static/apple-touch-icon.png', '/static/favicon-32.png', '/static/favicon-48.png']) {
    const iconRoute = webRoutes.find((r) => r.path === iconPath);
    assert.ok(iconRoute, `the route ${iconPath} is missing`);
    const iconRes = fakeRes();
    await iconRoute.handler(fakeReq('', {}), iconRes, new URL(`http://x${iconPath}`));
    assert.equal(iconRes.status, 200, `the image ${iconPath} is not available`);
    assert.ok(String(iconRes.headers['content-type']).startsWith('image/png'), `${iconPath} is not a png`);
  }

  assert.ok(loginPageHtml().includes('og:image'), 'there is no share image tag');
  assert.equal(selfedit.checkPath('src/web/static/rafiq.css').ok, true, 'CSS is not open to editing');
  assert.equal(selfedit.checkPath('src/web/static/mark.svg').ok, true, 'the logo is not open to editing');
  assert.equal(selfedit.checkPath('src/web/static/og.png').ok, false, 'images are allowed (they should not be)');
  ok('identity, static files and share tags are fine');
  function loginPageHtml() { return loginRes.body; }

  console.log('81) AA colour contrast for every brand token in both themes');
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
    // Chat bubbles explicitly: the user text on its bubble, and Rafiq text on its own.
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
  for (const [name, theme] of [['light', lightTokens], ['dark', darkTokens]]) {
    for (const [fg, bg, need] of pairs) {
      assert.ok(theme[fg] && theme[bg], `missing tokens in the ${name} theme: ${fg}/${bg}`);
      const value = contrast(theme[fg], theme[bg]);
      assert.ok(value >= need, `weak contrast in the ${name} theme: ${fg} on ${bg} = ${value.toFixed(2)} (needs ${need})`);
    }
    assert.ok(contrast('#FFFFFF', theme['brand-500']) >= 4.5, `white text on the brand button is weak in the ${name} theme`);
  }
  assert.equal(cssText.includes('skeleton'), false, 'the dead skeleton code is still there');
  assert.ok(cssText.includes('--maxw: 1100px'), 'the content max width is not set');
  ok('every brand colour passes AA in both themes');
  await fs.mkdir(path.join(process.cwd(), 'src/web/static'), { recursive: true });

  console.log('82) the full voice test plus the owner button');
  const fullTest = await ttsMod.ttsFullTest();
  assert.equal(fullTest.synthesis, true, `voice synthesis failed: ${fullTest.error}`);
  assert.ok(fullTest.oggBytes > 200, 'the OGG file is implausibly small');
  const memberTts = fakeRes();
  await find('POST', '/web/admin/tts-test').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue }).toString(), { cookie: `rafiq_session=${encodeURIComponent(memberSession)}; rafiq_csrf=${encodeURIComponent(csrfValue)}` }),
    memberTts,
  );
  assert.equal(memberTts.status, 404, 'a member could run the voice test');
  ok('the full voice test works and is owner only');

  console.log('83) hard barriers: self-edit files cannot break isolation');
  // The files Rafiq may edit himself: no database import, no filesystem, no
  // process spawning, and no query without a user_id.
  const allowedFiles = [
    'src/web/app.js', 'src/web/pages.js',
    'src/tools/notes.js', 'src/tools/reminders.js', 'src/tools/expenses.js',
    'src/tools/manage.js', 'src/tools/files.js', 'src/tools/voice.js',
    'src/tools/links.js', 'src/tools/summary.js',
  ];
  for (const file of allowedFiles) {
    const raw = await fs.readFile(path.join(process.cwd(), file), 'utf8');
    // The inline script in the page (read receipts) is stripped before the check: it runs
    // in the browser, not on the server, and only the nonce is allowed.
    const code = raw.replace(/<script[\s\S]*?<\/script>/g, '');
    if (file.startsWith('src/web/')) {
      assert.equal(/from '\.\.\/db\.js'/.test(code), false, `${file} imports the database`);
      assert.equal(/from 'node:(fs|child_process)'/.test(code), false, `${file} imports fs/child_process`);
      assert.equal(/\bfetch\(/.test(code), false, `${file} makes a network call`);
      assert.equal(/process\.env/.test(code), false, `${file} reads environment variables`);
    }
    // Any query on the user tables must carry a user_id.
    // It only counts as a query when the text starts with a SQL keyword (not HTML with delete in a link).
    const sqlStrings = [...code.matchAll(/`([^`]*)`/g)]
      .map((m) => m[1].trim())
      .filter((text) => /^(SELECT|WITH|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i.test(text));
    for (const sql of sqlStrings) {
      if (/\b(notes|reminders|expenses|facts|messages|users)\b/i.test(sql)) {
        assert.ok(/user_id/i.test(sql), `${file}: a query without user_id -> ${sql.slice(0, 80)}`);
      }
    }
  }
  ok('self-edit files are boxed in: no database, no network, and no query without a user_id');

  console.log('84) context: replying to a message, news with its summary, and the prompt rules');
  // 1) Replying to a message: the original text must enter the model context explicitly.
  geminiQueue.push({ text: 'Yes, you mean renewing the internet.' });
  await processUpdate({
    update_id: 8401,
    message: {
      message_id: 8401,
      chat: { id: Number(OWNER_CHAT) },
      from: { first_name: 'Test' },
      text: 'what exactly do you mean?',
      reply_to_message: { message_id: 8400, chat: { id: Number(OWNER_CHAT) }, from: { first_name: 'Test' }, text: 'remind me to renew the internet subscription tomorrow' },
    },
  });
  const lastPrompt = JSON.stringify(geminiCalls[geminiCalls.length - 1]);
  assert.ok(lastPrompt.includes('Replying to this message'), 'the reply has no context');
  assert.ok(lastPrompt.includes('remind me to renew the internet subscription'), 'the quoted message text is not in the context');

  // 2) The news message: the item itself is written, and the link is a source at the end.
  const { formatNewsDigest: formatDigest } = await import('../src/news.js');
  const digest = formatDigest([
    { id: 1, title: 'Central bank holds the rate', summary: 'The bank decided to hold the interest rate at 21.5% with inflation stable.', link: 'https://news.example/9' },
  ]);
  assert.ok(digest.includes('21.5'), 'the news summary is not in the message');
  assert.ok(digest.includes('Source: https://news.example/9'), 'the link is not written as a source');
  assert.ok(digest.indexOf('Central bank') < digest.indexOf('https://news.example/9'), 'the link comes before the item');

  // 3) Fixed prompt rules that reach the model with every message
  assert.ok(lastPrompt.includes('write the news itself') && lastPrompt.includes('instead of inventing a summary'), 'the news and link rules are not in the prompt');
  assert.ok(lastPrompt.includes('Source:'), 'the source rule is not in the prompt');
  assert.ok(lastPrompt.includes('Do not repeat what you already said'), 'the brevity rule is not in the prompt');
  ok('replying to a message, news with its summary, and the prompt rules');

  console.log('85) light and dark theme: cookie, html attribute, and readable bubbles');
  const prefRes = fakeRes();
  await find('GET', '/pref').handler(fakeReq('', {}), prefRes, new URL('http://x/pref?theme=dark&back=/web/chat'));
  assert.equal(prefRes.status, 303, 'the theme switch did not redirect');
  assert.equal(prefRes.headers.location, '/web/chat', 'the switch does not return to the same page');
  assert.ok(String(prefRes.headers['set-cookie']).includes('rafiq_theme=dark'), 'the theme was not saved in a cookie');

  const darkPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}; rafiq_theme=dark` }),
    darkPage,
    new URL('http://x/web/chat'),
  );
  assert.equal(darkPage.status, 200);
  assert.ok(darkPage.body.includes('data-theme="dark"'), 'the page does not follow the chosen theme');
  const lightPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    lightPage,
    new URL('http://x/web/chat'),
  );
  assert.ok(lightPage.body.includes('data-theme="light"'), 'the default theme is not light');
  assert.ok(lightPage.body.includes('/pref?theme=dark'), 'the theme switch button is missing');
  ok('light is the default, and the switch is saved and applied');

  console.log('86) the admin page: the sender name and the message kind');
  await q2("UPDATE users SET display_name = 'Owner', web_username = 'ahmed' WHERE id = $1", [ownerRow.id]);
  await q2(
    "INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','🎙 Voice note - meeting reminder','voice')",
    [ownerRow.id],
  );
  await q2(
    "INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','📷 Photo - electricity bill','photo')",
    [ownerRow.id],
  );
  const adminWithNames = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminWithNames,
    new URL('http://x/web/admin'),
  );
  assert.equal(adminWithNames.status, 200);
  assert.ok(adminWithNames.body.includes('Owner (@ahmed)'), 'the sender name is not shown');
  assert.ok(adminWithNames.body.includes('🎙 Voice note'), 'the voice kind is not clear');
  assert.ok(adminWithNames.body.includes('📷 Photo'), 'the photo kind is not clear');
  assert.ok(!adminWithNames.body.includes('<td>User</td>'), 'it still says the vague User label');
  // A member with no name and no username shows up by id
  await q2("UPDATE users SET display_name = NULL, web_username = NULL WHERE id = $1", [member2.id]);
  await q2("INSERT INTO messages (user_id, role, content, kind) VALUES ($1,'user','a message with no name','text')", [member2.id]);
  const adminFallback = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminFallback,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminFallback.body.includes(`Member #${member2.id}`), 'there is no clear fallback for a member with no name');
  ok('every message on the admin page has its sender and kind');
  await q2("UPDATE users SET display_name = 'Owner' WHERE id = $1", [ownerRow.id]);

  console.log('87) language: the interface is English only and the direction is ltr');
  const i18n = await import('../src/web/i18n.js');
  assert.ok(i18n.dictionaryKeys().length > 100, 'the dictionary is empty');
  assert.deepEqual(i18n.LANGS, ['en'], 'more than one language is configured');
  const enPref = fakeRes();
  await find('GET', '/pref').handler(fakeReq('', {}), enPref, new URL('http://x/pref?lang=en'));
  assert.equal(enPref.status, 303);
  assert.ok(String(enPref.headers['set-cookie']).includes('rafiq_lang=en'), 'the language was not saved');

  // The chat page renders the account history, so this test uses a fresh account with no messages:
  // it checks the interface text, not what a user wrote in the chat.
  const { resolveUser: pageResolve } = await import('../src/users.js');
  const pageUser = await pageResolve({ chatId: 'page-lang-1', displayName: 'Lang Test' });
  await query("UPDATE users SET status = 'active' WHERE id = $1", [pageUser.id]);
  const pageSession = await auth.createSession(pageUser.id);

  const enPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(pageSession)}; rafiq_lang=en` }),
    enPage,
    new URL('http://x/web/chat'),
  );
  assert.equal(enPage.status, 200);
  assert.ok(enPage.body.includes('lang="en"') && enPage.body.includes('dir="ltr"'), 'the page is not LTR');
  assert.ok(enPage.body.includes('New message'), 'the interface text is missing');
  assert.ok(!/[\u0600-\u06FF]/.test(enPage.body), 'Arabic text is still in the page');

  // The interface is English only, so an Arabic cookie must fall back to English.
  const arPage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(pageSession)}; rafiq_lang=ar` }),
    arPage,
    new URL('http://x/web/chat'),
  );
  assert.ok(arPage.body.includes('dir="ltr"') && arPage.body.includes('New message') && !/[\u0600-\u06FF]/.test(arPage.body), 'an Arabic cookie did not fall back to English');
  assert.match(arPage.body, /class="pref-toggle pref-lang" href="\/pref\?lang=/, 'the language link is missing');
  ok('the interface is English and the direction is ltr');

  console.log('88) read receipts: one tick when sent, two ticks after Rafiq replies, updated without a refresh');
  await q2('DELETE FROM messages WHERE user_id = $1', [ownerRow.id]);
  geminiQueue.push({ text: 'A reply so the read receipt is recorded.' });
  await processUpdate(say(8801, OWNER_CHAT, 'a message that tests the read receipt'));
  const readRows = await q2(
    "SELECT id, read_at FROM messages WHERE user_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 1",
    [ownerRow.id],
  );
  assert.ok(readRows.rows[0].read_at, 'the read time was not recorded after the reply');

  const chatAfter = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    chatAfter,
    new URL('http://x/web/chat'),
  );
  assert.ok(chatAfter.body.includes('✓✓'), 'the double tick is not shown');
  // One header only: the green chat header is the site header, with no duplicate.
  assert.equal((chatAfter.body.match(/<header class="topbar/g) || []).length, 1, 'there is more than one header');
  assert.match(chatAfter.body, /<header class="topbar chat-topbar">/);
  assert.match(chatAfter.body, /class="chat-avatar"/);
  assert.ok(!chatAfter.body.includes('class="chat-head"'), 'the old chat header is still there');
  assert.match(chatAfter.body, /chat-topbar[\s\S]*pref-lang[\s\S]*pref-toggle/);
  assert.match(chatAfter.body, /<time datetime="[^"]+">/);
  assert.match(chatAfter.body, /class="chat-composer" method="post" action="\/web\/chat"/);
  assert.match(chatAfter.body, /type="submit" aria-label="Send"/);
  assert.equal(darkTokens['chat-wall'], '#0B141A');
  assert.equal(darkTokens['chat-own'], '#005C4B');
  assert.equal(darkTokens['chat-bot'], '#202C33');
  // The language button is just two letters, and the theme icon is a sun/moon, not text symbols.
  assert.match(chatAfter.body, /pref-lang[^>]*>.*>EN<.*>AR</s);
  assert.ok(!/[☾☀]/.test(chatAfter.body), 'the theme icon is still a text symbol');
  assert.match(chatAfter.body, /<circle cx="12" cy="12" r="4"\/><path d="M12 [^"]*M12 [^"]*"/s, 'the light-theme sun icon is missing');
  assert.ok(!chatAfter.body.includes('M20 14.2A8.2'), 'the light theme shows a moon');
  assert.match(chatAfter.body, /class="prefs" dir="ltr"/);
  assert.ok(/script nonce="/.test(chatAfter.body), 'the refresh script is missing');
  assert.ok(String(chatAfter.headers['content-security-policy']).includes("script-src 'nonce-"), 'the CSP does not allow the nonce');

  const stateRes = fakeRes();
  await find('GET', '/web/chat/state').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    stateRes,
    new URL('http://x/web/chat/state'),
  );
  assert.equal(stateRes.status, 200, 'the state route does not work');
  const stateBody = JSON.parse(stateRes.body);
  assert.ok(stateBody.messages.some((m) => m.read === true), 'the state has no read message');
  const anonState = fakeRes();
  await find('GET', '/web/chat/state').handler(fakeReq('', {}), anonState, new URL('http://x/web/chat/state'));
  assert.equal(anonState.status, 401, 'the state is open without a session');
  ok('read receipts are recorded and updated without a refresh');

  console.log('89) the improvement log: every proposal and refusal is recorded with its reason and shown to the owner');
  const rejected = await selfedit.proposeChange({
    user: ownerRow,
    summary: 'an attempt to edit settings',
    files: [{ path: 'src/config.js', content: '// x' }],
  });
  assert.equal(rejected.ok, false);
  const logged = await q2(
    "SELECT status, reason FROM self_edits WHERE status = 'rejected' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(logged.rows[0].status, 'rejected', 'the refusal was not recorded');
  assert.ok(String(logged.rows[0].reason).includes('without the owner approval'), 'the refusal reason is not recorded');

  const adminImprovements = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminImprovements,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminImprovements.body.includes('Recent improvements'), 'the improvements section is missing');
  assert.ok(adminImprovements.body.includes('Rejected'), 'the rejected state is not shown');
  ok('the improvement log records the reason and shows it');

  console.log('90) the bottom navigation: a brand-coloured bar and a clear active item');
  // The tokens in the CSS: the bar is green and the active item is white with green text, at AA contrast.
  const navCss = await fs.readFile(path.join(process.cwd(), 'src/web/static/rafiq.css'), 'utf8');
  const navTokens = grab(navCss.split('[data-theme="dark"]')[0]);
  const navDark = { ...navTokens, ...grab(navCss.split('[data-theme="dark"]')[1].split('@media')[0]) };
  for (const [name, theme] of [['light', navTokens], ['dark', navDark]]) {
    for (const [fg, bg, need] of [
      ['nav-fg', 'nav-bg', 4.5],
      ['nav-active-fg', 'nav-active-bg', 4.5],
      ['danger-btn-fg', 'danger-btn-bg', 4.5],
    ]) {
      assert.ok(theme[fg] && theme[bg], `missing bar tokens in the ${name} theme: ${fg}/${bg}`);
      const value = contrast(theme[fg], theme[bg]);
      assert.ok(value >= need, `weak bar contrast in the ${name} theme: ${fg} on ${bg} = ${value.toFixed(2)}`);
    }
    // The white disc of the active item must stand out on the green (a clear difference, not a hint).
    assert.ok(contrast(theme['nav-active-bg'], theme['nav-bg']) >= 3, `the active item does not stand out from the bar in the ${name} theme`);
  }
  // Every item in the bar has an icon, and the current one is marked with aria-current.
  const navHtmlText = chatAfter.body.slice(chatAfter.body.indexOf('<nav class="drawer"'), chatAfter.body.indexOf('</nav>'));
  assert.equal((navHtmlText.match(/<svg /g) || []).length, (navHtmlText.match(/<a href=/g) || []).length, 'every menu item needs an icon');
  assert.equal((navHtmlText.match(/aria-current="page"/g) || []).length, 1, 'the active item is not marked on its own');
  assert.ok(navHtmlText.includes('class="ico"'), 'the icons are missing from the bar');
  assert.ok(navCss.includes('background: var(--nav-bg)'), 'the bar does not use the brand colour');
  assert.ok(navCss.includes('.nav a[aria-current="page"]'), 'the active item style is missing');
  // Long text with no spaces (the state JSON) must wrap inside the card, not spill out.
  assert.ok(navCss.includes('overflow-wrap: anywhere'), 'long text does not wrap');
  ok('the bottom bar is green and the active item is clear at AA contrast');

  console.log('91) fonts: Tajawal for body text and Cairo for headings');
  assert.ok(navCss.includes('--font-body: Tajawal'), 'the body font is not Tajawal');
  assert.ok(navCss.includes('--font-head: Cairo'), 'the heading font is not Cairo');
  assert.equal(navCss.includes('Almarai'), false, 'Almarai is still in the CSS');
  assert.ok(chatAfter.body.includes('family=Tajawal'), 'Tajawal is not loaded from Google Fonts');
  assert.ok(chatAfter.body.includes('family=Cairo'), 'Cairo is not loaded from Google Fonts');
  assert.equal(chatAfter.body.includes('family=Almarai'), false, 'Almarai is still loaded');
  ok('the fonts are Tajawal and Cairo');

  console.log('92) the development loop: a small patch only, one at a time');
  const improve = await import('../src/improve.js');
  const cssFile = await fs.readFile(path.join(process.cwd(), 'src/web/static/rafiq.css'), 'utf8');
  const goodPatch = improve.applyPatch(cssFile, { find: '--maxw: 1100px', replace: '--maxw: 1080px' });
  assert.equal(goodPatch.ok, true, 'the valid patch was rejected');
  assert.ok(goodPatch.content.includes('--maxw: 1080px'), 'the patch was not applied');
  assert.equal(improve.applyPatch(cssFile, { find: 'not there at all', replace: 'x' }).ok, false, 'missing text was accepted');
  assert.equal(improve.applyPatch(cssFile, { find: '--r-sm: 8px', replace: '--r-sm: 8px' }).ok, false, 'an empty change was accepted');
  const repeated = improve.applyPatch(cssFile, { find: '}', replace: ' }' });
  assert.equal(repeated.ok, false, 'repeated text was accepted');
  assert.ok(improve.IDEAS.length >= 4, 'the idea list is empty');

  // The idea from a repeated log error: the path is read from the stack, and it scores above UI text
  assert.equal(
    improve.errorPathFromStack('error: x\n    at async query (file:///opt/render/project/src/src/db.js:22:12)\n    at async tickMeetings (file:///opt/render/project/src/src/meetings.js:319:20)'),
    'src/meetings.js',
    'the error path is not read from the stack',
  );
  await q2("DELETE FROM error_log WHERE message = 'stub repeated failure'");
  for (let i = 0; i < 3; i += 1) {
    await q2("INSERT INTO error_log (source, message, stack) VALUES ('test.loop', 'stub repeated failure', 'error: stub\n    at async tickMeetings (file:///opt/render/project/src/src/web/i18n.js:88:3)')");
  }
  const minedIdeas = await improve.mineEvidence();
  const errorIdea = minedIdeas.find((idea) => String(idea.key).includes('stub repeated failure'));
  assert.ok(errorIdea, 'there is no idea from the repeated error');
  assert.equal(errorIdea.path, 'src/web/i18n.js', 'the error idea path is wrong');
  assert.ok(Number(errorIdea.score) >= 45, 'the repeated error scores below the UI text');
  await q2("DELETE FROM error_log WHERE message = 'stub repeated failure'");

  // A path edited successfully in the last week is not repeated: the loop kept circling the same UI text
  await q2("UPDATE self_edits SET status = 'closed'");
  await q2(
    "INSERT INTO self_edits (branch, summary, files, status) VALUES ('rafiq/test-cool', 'test', $1::jsonb, 'verified')",
    [JSON.stringify([{ path: 'src/web/i18n.js', content: 'x' }])],
  );
  const cooledPaths = await improve.recentEditPaths();
  assert.ok(cooledPaths.has('src/web/i18n.js'), 'the recently edited path is not recorded');
  await q2(
    "INSERT INTO settings (key, value) VALUES ('improve_backlog', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify([
      { key: 'cool-i18n', title: 'interface text', path: 'src/web/i18n.js', instruction: 'x', evidence: 'x', score: 50, status: 'pending', created_at: new Date().toISOString() },
      { key: 'cool-css', title: 'CSS improvement', path: 'src/web/static/rafiq.css', instruction: 'x', evidence: 'x', score: 5, status: 'pending', created_at: new Date().toISOString() },
    ])],
  );
  const pickedAfterCool = await improve.pickIdea();
  assert.equal(pickedAfterCool.idea?.key, 'cool-css', 'the loop picked a path that was touched recently');
  // The daily summary on the free plan: the server sleeps, so a summary whose time passed
  // must go out as soon as it wakes instead of being lost. The maths uses Cairo time, not the server time.
  const eveningCairo = new Date('2026-12-24T19:30:00Z'); // 21:30 in Cairo
  const morningCairo = new Date('2026-12-24T06:00:00Z'); // 08:00 in Cairo
  assert.equal(
    improve.digestDue({ now: eveningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-24' }).reason,
    'already-sent',
    'the summary was sent twice on the same day',
  );
  const onTime = improve.digestDue({ now: eveningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-23' });
  assert.equal(onTime.due, true, 'the summary time passed and there is no summary today');
  assert.equal(onTime.catchup, false, 'an on-time summary was marked as a catch-up');
  const late = improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: '2026-12-23' });
  assert.equal(late.due, true, 'a missed daily summary was lost instead of going out when the app wakes');
  assert.equal(late.catchup, true, 'a missed summary is not marked as a catch-up');
  assert.equal(
    improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '21:00', lastDay: null }).due,
    false,
    'the summary went out before its time the first time',
  );
  assert.equal(
    improve.digestDue({ now: morningCairo, tz: 'Africa/Cairo', digestAt: '25:00', lastDay: '2026-12-23' }).reason,
    'bad-hour',
    'a wrong summary hour did not stop the send',
  );
  // The scheduler never locks forever: a hung tick is released after the timeout and a stale lock is cleared.
  // The automation owner must be read with the chat id and timezone, otherwise the summary returns
  // "no-owner-chat" on every tick with no error at all.
  const loopOwner = await improve.ownerForLoop();
  assert.ok(loopOwner?.chat_id, 'the automation owner chat id is not read');
  assert.ok(loopOwner?.timezone, 'the automation owner timezone is not read');
  const guard = await import('../src/tickguard.js');
  assert.deepEqual(await guard.withTimeout(() => 'ok', 50), { value: 'ok' }, 'the fast step did not return its value');
  const hung = await guard.withTimeout(() => new Promise(() => {}), 30);
  assert.equal(hung.timedOut, true, 'a hung tick is never released');
  const failing = await guard.withTimeout(() => { throw new Error('boom'); }, 50);
  assert.equal(failing.error?.message, 'boom', 'the step error was lost');
  assert.equal(guard.isStaleLock(Date.now() - 6 * 60 * 1000, Date.now(), 5 * 60 * 1000), true, 'a stale lock was not cleared');
  assert.equal(guard.isStaleLock(Date.now() - 1000, Date.now(), 5 * 60 * 1000), false, 'a fresh lock was cleared');
  assert.equal(guard.isStaleLock(0, Date.now(), 5 * 60 * 1000), false, 'a missing lock was counted as stale');
  await q2("UPDATE self_edits SET status = 'closed' WHERE branch = 'rafiq/test-cool'");
  for (const idea of improve.IDEAS) assert.equal(selfedit.checkPath(idea.path).ok, true, `an idea points at a forbidden file: ${idea.path}`);
  ok('the patch applies once and only to allowed files');

  console.log('93) automatic revert: the decision comes from the numbers');
  const clean = { errors24h: 0, failureRate: 0 };
  assert.equal(improve.shouldRevert(clean, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 10, failureRate: 0 }).revert, false);
  assert.equal(improve.shouldRevert(clean, { errorsSinceDeploy: 3, hoursSinceDeploy: 0.25, userMsgs: 0, failureRate: 0 }).revert, true, '3 errors on a clean baseline is not enough to revert');
  assert.equal(improve.shouldRevert({ errors24h: 40, failureRate: 0.05 }, { errorsSinceDeploy: 3, hoursSinceDeploy: 0.25, userMsgs: 0, failureRate: 0 }).revert, false, 'normal noise on a dirty baseline caused a revert');
  assert.equal(
    improve.shouldRevert({ errors24h: 0, failureRate: 0 }, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 6, failureRate: 0.5 }).revert,
    true,
    'a high failure rate did not cause a revert',
  );
  assert.equal(
    improve.shouldRevert({ errors24h: 0, failureRate: 0 }, { errorsSinceDeploy: 0, hoursSinceDeploy: 1, userMsgs: 2, failureRate: 1 }).revert,
    false,
    'a small sample (2 messages) caused a revert',
  );
  ok('the revert decision takes the numbers into account');

  console.log('94) a full cycle: idea -> branch -> gate -> merge -> baseline');
  await q2("UPDATE self_edits SET status = 'closed' WHERE status IN ('pr_open','merged_waiting','deployed')");
  // The idea the cycle will pick is fixed here, so the error ideas other tests
  // planted in error_log cannot change the result of this test.
  await q2(
    "INSERT INTO settings (key, value) VALUES ('improve_backlog', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify([{ key: 'test-cycle', title: 'cycle test', path: 'src/web/i18n.js', instruction: 'improve the text', evidence: 'test', score: 999, status: 'pending', created_at: new Date().toISOString() }])],
  );
  const calls = { propose: [], merge: [], ask: 0 };
  const cycle = await improve.runCycle({
    user: ownerRow,
    now: new Date(Date.now() + 30 * 3600 * 1000),
    read: async () => ({ path: 'src/web/i18n.js', content: cssFile }),
    ask: async () => {
      calls.ask += 1;
      return { summary: 'clearer text for the composer', find: '--maxw: 1100px', replace: '--maxw: 1100px ' };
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
  assert.equal(cycle.ok, true, `the cycle failed: ${cycle.error}`);
  assert.equal(calls.ask, 1, 'the model was called more than once');
  assert.equal(calls.propose.length, 1, 'the branch was created more than once');
  assert.equal(calls.merge.length, 1, 'the merge did not happen');
  assert.equal(calls.propose[0].files.length, 1, 'more than one file in the change');
  assert.equal(calls.propose[0].files[0].path, 'src/web/i18n.js', 'the file is wrong');
  const savedBaseline = await q2('SELECT baseline FROM self_edits WHERE id = 9001');
  // The row does not exist because propose is stubbed in the test, so we check the baseline was computed and passed.
  assert.ok(cycle.baseline && typeof cycle.baseline.errors24h === 'number', 'the baseline was not computed');
  assert.ok(calls.merge[0].id === 9001, 'the merge was called on the wrong edit');
  ok('the cycle picks an idea, opens a branch, and passes the baseline to the merge');

  console.log('95) the automatic revert works from the database');
  await q2("UPDATE self_edits SET status = 'closed'");
  const badRow = await q2(
    `INSERT INTO self_edits (branch, summary, files, status, baseline, deploy_started_at)
     VALUES ('rafiq/bad-one', 'an improvement that made things worse', '[]', 'deployed', $1, now() - interval '30 minutes') RETURNING id`,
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
  assert.ok(reverted.length === 1, `the automatic revert did not run: ${JSON.stringify(autoResult)}`);
  assert.equal(reverted[0].id, badRow.rows[0].id, 'the revert was called on the wrong improvement');
  assert.ok(String(reverted[0].reason).includes('errors'), 'the revert reason is not clear');
  // We clear the error log so the healthy scenario is genuinely clean (the tests
  // themselves record deliberate errors earlier).
  await q2('DELETE FROM error_log');
  await q2("UPDATE self_edits SET status = 'reverted' WHERE id = $1", [badRow.rows[0].id]);

  // And the healthy scenario: no new errors means the improvement is verified, not reverted.
  const goodRow = await q2(
    `INSERT INTO self_edits (branch, summary, files, status, baseline, deploy_started_at)
     VALUES ('rafiq/good-one', 'a healthy improvement', '[]', 'deployed', $1, now() - interval '30 minutes') RETURNING id`,
    [JSON.stringify({ errors24h: 0, failureRate: 0 })],
  );
  const noRevert = [];
  await improve.tickImprovements(new Date(), { revert: async (args) => { noRevert.push(args); return { ok: true }; } });
  assert.equal(noRevert.length, 0, 'a healthy improvement was reverted');
  const goodStatus = await q2('SELECT status FROM self_edits WHERE id = $1', [goodRow.rows[0].id]);
  assert.equal(goodStatus.rows[0].status, 'verified', 'the healthy improvement was not verified');
  ok('the automatic revert reverts what made things worse and leaves the healthy one alone');

  console.log('95b) the gate on GitHub: merge only when the run is green');
  const { config: cfg } = await import('../src/config.js');
  const oldMode = cfg.selfEdit.gateMode;
  cfg.selfEdit.gateMode = 'actions';
  const greenGate = await selfedit.gateFor('rafiq/test-branch');
  assert.equal(greenGate.ok, true, `the actions gate refused a successful run: ${greenGate.error}`);
  assert.ok(String(greenGate.url || '').includes('actions/runs'), 'the run link is not returned');
  cfg.selfEdit.gateMode = oldMode;
  ok('the gate reads the GitHub result');

  console.log('96) the revert-the-last-improvement button on the admin page');
  const revertAsMember = fakeRes();
  await find('POST', '/web/admin/revert').handler(
    fakeReq(new URLSearchParams({ csrf: csrfValue }).toString(), {
      cookie: `rafiq_session=${encodeURIComponent(memberSession)}; rafiq_csrf=${encodeURIComponent(csrfValue)}`,
    }),
    revertAsMember,
  );
  assert.equal(revertAsMember.status, 404, 'a member could revert an improvement');
  const adminPageAfter = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    adminPageAfter,
    new URL('http://x/web/admin'),
  );
  assert.ok(adminPageAfter.body.includes('Revert the last improvement'), 'the revert button is not shown to the owner');
  assert.ok(adminPageAfter.body.includes('action="/web/admin/revert"'), 'the button is not wired to the route');
  ok('the revert button is shown to the owner only');

  console.log('97) provider health: 3 failures take it out of the rotation and it comes back on its own');
  providerHealthMod.reset();
  assert.equal(providerHealthMod.isDown('gemini'), false, 'a healthy provider was marked down');
  providerHealthMod.markOk('gemini');
  for (let i = 0; i < 3; i += 1) providerHealthMod.markFail('gemini', new Error('Gemini 503'));
  assert.equal(providerHealthMod.isDown('gemini'), true, '3 failures did not take the provider out');
  const usable = providerHealthMod.usableChain(['gemini', 'groq']);
  assert.deepEqual(usable.chain, ['groq'], 'the chain still has a provider that is down');
  assert.equal(providerHealthMod.isDown('gemini', Date.now() + 2 * 60_000), false, 'the provider did not come back after the window');
  providerHealthMod.reset();
  assert.equal(providerHealthMod.isDown('gemini'), false, 'reset did not clear the state');
  ok('a provider that is down leaves the rotation and comes back on its own');

  console.log('98) a provider is down -> the reply comes from the next one and the switch is recorded');
  const llmMod = await import('../src/llm/index.js');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  // Gemini is down and groq fails inside the request itself, so cloudflare answers.
  for (let i = 0; i < 3; i += 1) providerHealthMod.markFail('gemini', new Error('Gemini 500'));
  groqFails = 20;
  const fell = await llmMod.complete({ system: 'You are Rafiq', messages: [{ role: 'user', content: 'tell me something' }] });
  groqFails = 0;
  assert.equal(fell.provider, 'cloudflare', `the reply came from ${fell.provider}, not from the next provider`);
  assert.ok(fell.text, 'the fallback reply has no text');
  const switchEvents = await q2('SELECT provider, kind, error FROM provider_events ORDER BY id DESC LIMIT 6');
  assert.ok(
    switchEvents.rows.some((row) => row.kind === 'switch' && row.provider === 'cloudflare'),
    `the switch was not recorded: ${JSON.stringify(switchEvents.rows)}`,
  );
  providerHealthMod.reset();
  ok('a provider that is down is skipped and the switch is recorded');

  console.log('99) a slow provider does not hold up the reply');
  providerHealthMod.reset();
  // The timeout is shortened here only, so the test stays fast without affecting the others.
  const { config: cfgHealth } = await import('../src/config.js');
  const oldTimeout = cfgHealth.llmHealth.attemptTimeoutMs;
  cfgHealth.llmHealth.attemptTimeoutMs = 300;
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'The slow Gemini reply.' });
  geminiDelayMs = 3000;
  const startedAt = Date.now();
  const slow = await llmMod.complete({ system: 'You are Rafiq', messages: [{ role: 'user', content: 'tell me something' }] });
  const took = Date.now() - startedAt;
  geminiDelayMs = 0;
  cfgHealth.llmHealth.attemptTimeoutMs = oldTimeout;
  assert.ok(took < 2000, `the reply was held up ${took}ms by a slow provider`);
  assert.notEqual(slow.provider, 'gemini', 'the reply waited for the slow provider');
  assert.ok(slow.text, 'no reply from the fallback provider');
  providerHealthMod.reset();
  ok('a slow provider is cut off and the user still gets a reply');

  console.log('100) the admin page shows provider switches');
  const providerPage = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(ownerSession)}` }),
    providerPage,
    new URL('http://x/web/admin'),
  );
  assert.ok(providerPage.body.includes('Provider switches'), 'the providers section is missing');
  assert.ok(providerPage.body.includes('groq'), 'the provider name is not shown');
  ok('the page shows which provider goes down');

  console.log('101) Rafiq can explain who he is and where his site is');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'I am Rafiq' });
  await processUpdate(say(15001, OWNER_CHAT, 'where do I find you?'));
  const identityPrompt = JSON.stringify(lastRequest().systemInstruction);
  for (const fact of ['personal assistant', 'https://example.com', 'on Telegram', 'chat, notes, reminders, expenses, status, admin and sign-in', 'Your account data is the same', 'continuous development loop', 'my_changes', 'Never deny that you develop yourself']) {
    assert.ok(identityPrompt.includes(fact), `Missing identity fact: ${fact}`);
  }
  ok('Rafiq identity and his site link are in the real model request');

  console.log('102) a Telegram link you can tap, with no guessing and no markdown');
  geminiQueue.push({ text: 'You can use [the Rafiq site](https://example.com) or [another site](https://github.com).' });
  await processUpdate(say(15002, OWNER_CHAT, 'where is the site?'));
  const linkReply = textsTo(OWNER_CHAT).at(-1);
  assert.ok(linkReply.split('\n').includes('https://example.com'), linkReply);
  assert.doesNotMatch(linkReply, /\]\(|https:\/\/github\.com/);
  const { sendText } = await import('../src/telegram-api.js');
  await sendText(OWNER_CHAT, 'Source: [an item](https://news.example/a_(b))');
  const sourceReply = textsTo(OWNER_CHAT).at(-1);
  assert.ok(sourceReply.split('\n').includes('https://news.example/a_(b)'), sourceReply);
  assert.doesNotMatch(sourceReply, /\]\(/);
  ok('a correct link sits alone on its line, and unconfirmed model links are not sent');

  console.log('103) two web messages at once: every reply stays with its own message');
  providerHealthMod.reset();
  geminiQueue.length = 0;
  await q2('DELETE FROM messages WHERE user_id = $1', [ownerRow.id]);
  const greeting = 'good morning Rafiq';
  const question = 'what can you help me with and what do you offer, Rafiq?';
  const greetingReply = 'Good morning, owner.';
  const questionReply = 'I can save your notes and set reminders.';
  // Each reply is tagged with its own message, so the two concurrent requests do not take each other's reply.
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
  assert.ok(turns.length >= 2, 'the two requests did not reach the model');
  // No request sees the other message in the same conversation, and no reply goes to the other sender.
  for (const turn of turns) assert.ok(JSON.stringify(turn.systemInstruction).includes('personal assistant of'), 'a turn went out without the account system prompt');
  const firstTurnText = JSON.stringify(turns[0].contents);
  const firstInbound = firstTurnText.includes(greeting) ? greeting : question;
  const secondInbound = firstInbound === greeting ? question : greeting;
  const firstReply = firstInbound === greeting ? greetingReply : questionReply;
  // The important part: the first request does not see the message that arrived after it.
  assert.ok(!firstTurnText.includes(secondInbound), 'the first request saw the second message');
  const lastTurnText = JSON.stringify(turns[turns.length - 1].contents);
  assert.ok(lastTurnText.includes(secondInbound), 'the second request does not see its own message');
  assert.ok(lastTurnText.includes(firstReply), 'the first reply is not in the second history');
  const ordered = await q2('SELECT content, read_at FROM messages WHERE user_id = $1 ORDER BY id', [ownerRow.id]);
  const contents = ordered.rows.map(r => r.content);
  assert.equal(contents.length, 4, JSON.stringify(contents));
  // Every reply must come after its own question, whichever arrived first.
  const replyFor = { [greeting]: greetingReply, [question]: questionReply };
  assert.equal(contents[1], replyFor[contents[0]], JSON.stringify(contents));
  assert.equal(contents[3], replyFor[contents[2]], JSON.stringify(contents));
  assert.ok(ordered.rows[0].read_at && ordered.rows[2].read_at, 'the read receipt was recorded on the wrong message');
  ok('the web request carries the history and the last question, and messages and replies stay in order');

  console.log('104) a greeting instead of an answer is repaired once, without re-running tools');
  const { needsDirectAnswer } = await import('../src/direct-answer.js');
  assert.equal(needsDirectAnswer('what can you help me with and what do you offer?', 'Good morning. How can I help?'), true);
  assert.equal(needsDirectAnswer('good morning Rafiq', 'Good morning, owner!'), false);
  assert.equal(needsDirectAnswer('when is the trip?', 'A trip from which airport?'), false);
  assert.equal(needsDirectAnswer('what can you do?', 'How can I help? I can set a reminder or save a note.'), false);
  providerHealthMod.reset();
  geminiQueue.length = 0;
  geminiQueue.push({ text: 'Good morning. How can I help?' }, { text: 'I can save your notes, set your reminders, and track expenses.' });
  const repairMarker = geminiCalls.length;
  await postChat('what can you help me with, Rafiq?');
  const repairCalls = geminiCalls.slice(repairMarker).filter(call => call.systemInstruction);
  assert.equal(repairCalls.length, 2);
  assert.ok(!repairCalls[1].tools?.length, 'the repair must not run any tool');
  const saved = await q2("SELECT content FROM messages WHERE user_id = $1 AND role = 'assistant' ORDER BY id DESC LIMIT 1", [ownerRow.id]);
  assert.match(saved.rows[0].content, /track expenses/);
  ok('the owner question gets a real example instead of a repeated greeting');

  console.log('105) an instant reaction to the incoming message before any reply');
  geminiQueue.push({ text: 'All right, owner.' });
  const beforeReaction = telegramCalls.length;
  await processUpdate(say(9101, OWNER_CHAT, 'reaction test'));
  const freshCalls = telegramCalls.slice(beforeReaction);
  const reactionCall = freshCalls.find((c) => c.method === 'setMessageReaction');
  assert.ok(reactionCall, 'there is no reaction on the message');
  assert.equal(String(reactionCall.payload.message_id), '9101');
  assert.ok(['👍', '👌', '💯'].includes(reactionCall.payload.reaction[0].emoji), 'the plain message reaction is wrong');
  const firstReplyAt = freshCalls.findIndex((c) => c.method === 'sendMessage');
  assert.ok(freshCalls.indexOf(reactionCall) < firstReplyAt, 'the reaction went out after the reply, not before');
  ok('the reaction lands as soon as the message arrives');

  console.log('105b) the reaction changes with the kind of message');
  const { pickReaction } = await import('../src/reactions.js');
  assert.ok(['🤔', '🤨'].includes(pickReaction({ text: 'what are the factory times tomorrow?', id: 1 }).emoji));
  assert.ok(['🎉', '🔥', '👏'].includes(pickReaction({ text: 'congratulations, the work is done and it shipped successfully', id: 2 }).emoji));
  assert.ok(['😢', '🙏'].includes(pickReaction({ text: 'there is a problem, the work is broken and it is late', id: 3 }).emoji));
  assert.ok(['🤩', '👀'].includes(pickReaction({ kind: 'photo', id: 4 }).emoji));
  assert.ok(['🤝', '👀'].includes(pickReaction({ kind: 'voice', id: 5 }).emoji));
  assert.ok(['❤', '🙏', '🔥'].includes(pickReaction({ text: 'thanks Rafiq, appreciate it', id: 6 }).emoji));
  const variety = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((id) => pickReaction({ text: 'a plain message', id }).emoji));
  assert.ok(variety.size >= 2, 'the reaction is the same on every message');
  assert.equal(pickReaction({ text: 'a plain message', id: 9 }).emoji, pickReaction({ text: 'a plain message', id: 9 }).emoji);
  telegramFiles.set('PHOTO2', { path: 'photos/file_9.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]) });
  geminiQueue.push({ text: 'This photo is an electricity bill.' });
  const beforePhoto = telegramCalls.length;
  await processUpdate(withMedia(9103, OWNER_CHAT, { photo: [{ file_id: 'PHOTO2', file_size: 5 }] }, 'what is this bill?'));
  const photoReaction = telegramCalls.slice(beforePhoto).find((c) => c.method === 'setMessageReaction');
  assert.ok(photoReaction, 'there is no reaction on the photo');
  assert.ok(['🤩', '👀'].includes(photoReaction.payload.reaction[0].emoji), 'the photo reaction is wrong');
  ok('every kind of message gets a fitting reaction');

  console.log('106) a voice note in gets a voice note back');
  telegramFiles.set('VOICE3', { path: 'voice/file_3.oga', bytes: Buffer.from('OggS-voice-3') });
  geminiQueue.push({ text: 'remind me about the factory call tomorrow morning.' }, { text: 'Sure, owner. I will remind you about the factory call tomorrow morning.' });
  const voiceOutBefore = telegramCalls.filter((c) => c.method === 'sendVoice').length;
  await processUpdate(withMedia(9102, OWNER_CHAT, { voice: { file_id: 'VOICE3', mime_type: 'audio/ogg', duration: 4 } }));
  const voiceOut = telegramCalls.filter((c) => c.method === 'sendVoice');
  assert.equal(voiceOut.length, voiceOutBefore + 1, 'there is no voice reply to the voice note');
  assert.ok(voiceOut.at(-1).multipart && voiceOut.at(-1).bytes > 500, 'the voice reply is not a real file');
  assert.ok(!textsTo(OWNER_CHAT).some((t) => t.includes('remind you about the factory call')), 'the reply also went out as text');
  ok('a voice note gets a voice note back');

  console.log('107) the real change log Rafiq shows from');
  await q2(
    "INSERT INTO self_edits (user_id, branch, summary, status, pr_number, pr_url) VALUES ($1,'rafiq/test','made the chat bubbles look like WhatsApp','verified',9,'https://github.com/elrefaie/rafiq/pull/9')",
    [ownerRow.id],
  );
  const changesResult = await runTool('my_changes', { limit: 3 }, ownerRow);
  assert.equal(changesResult.ok, true, changesResult.error);
  assert.ok(changesResult.changes.some((c) => c.summary.includes('chat bubbles')), JSON.stringify(changesResult.changes));
  assert.ok(changesResult.text.includes('PR #9'), changesResult.text);
  assert.match(changesResult.text, /\d{2}\/\d{2}\/\d{4}/, 'the date is not in the log');
  const memberChanges = await runTool('my_changes', {}, { id: ownerRow.id, role: 'member' });
  assert.equal(memberChanges.ok, false, 'the tool worked for a member');
  ok('the change log returns the real improvements with their dates');

  console.log('108) a voice note reaction comes from what it says, not from being a voice note');
  telegramFiles.set('VOICE4', { path: 'voice/file_4.oga', bytes: Buffer.from('OggS-voice-4') });
  geminiQueue.push({ text: 'what are the factory times tomorrow?' }, { text: 'The factory opens at 8 AM.' });
  const beforeVoiceReaction = telegramCalls.length;
  await processUpdate(withMedia(9105, OWNER_CHAT, { voice: { file_id: 'VOICE4', mime_type: 'audio/ogg', duration: 3 } }));
  const voiceReaction = telegramCalls.slice(beforeVoiceReaction).find((c) => c.method === 'setMessageReaction');
  assert.ok(voiceReaction, 'there is no reaction on the voice note');
  assert.ok(['🤔', '🤨'].includes(voiceReaction.payload.reaction[0].emoji), `the voice note reaction is wrong: ${voiceReaction.payload.reaction[0].emoji}`);
  ok('the voice note gets a reaction based on its meaning');

  console.log('109) a momentary Telegram blip does not reach the user as an error message');
  telegramFailOnce = 1;
  geminiQueue.push({ text: 'A reply that arrived after the retry.' });
  const beforeBlip = telegramCalls.length;
  await processUpdate(say(9106, OWNER_CHAT, 'tell me something quick'));
  const blipTexts = telegramCalls.slice(beforeBlip).filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text || ''));
  assert.ok(blipTexts.some((t) => t.includes('A reply that arrived after the retry')), 'the reply did not arrive after the retry');
  assert.ok(!blipTexts.some((t) => t.includes('Something went wrong')), 'the user saw the error message');
  ok('the send is retried once and the reply arrives');

  console.log('110) the PWA manifest and the Android assetlinks');
  const manifestRes = fakeRes();
  await find('GET', '/manifest.webmanifest').handler(fakeReq('', {}), manifestRes, new URL('http://x/manifest.webmanifest'));
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#0E7C66');
  assert.equal(manifest.dir, 'rtl');
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'), 'the 192 icon is missing');
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512'), 'the 512 icon is missing');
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
  assert.ok(loginPageHtml().includes('/manifest.webmanifest'), 'the manifest is not linked from the page');
  ok('the site is ready to install as an Android app');

  console.log('111) the public /join signup: pending until the owner approves');
  const joinFormRes = fakeRes();
  await find('GET', '/join').handler(fakeReq('', {}), joinFormRes, new URL('http://x/join'));
  assert.equal(joinFormRes.status, 200, 'the /join page does not open');
  assert.ok(joinFormRes.body.includes('action="/join"'), 'the form is missing');
  assert.ok(joinFormRes.body.includes('name="website"'), 'the bot trap is missing');
  assert.ok(joinFormRes.body.includes('name="started"'), 'the timing field is missing');

  const started = Date.now() - 5000;
  const form = (extra = {}) => new URLSearchParams({
    name: 'Sara', username: 'sara_test', password: 'Rafiq2026pass', confirm: 'Rafiq2026pass',
    started: String(started), website: '', ...extra,
  }).toString();

  const trapRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ website: 'http://spam' }), {}), trapRes, new URL('http://x/join'));
  assert.equal(trapRes.status, 400, 'the bot trap does not work');

  const fastRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ started: String(Date.now()) }), {}), fastRes, new URL('http://x/join'));
  assert.equal(fastRes.status, 400, 'an instant submit was accepted');

  const weakRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ password: 'short', confirm: 'short' }), {}), weakRes, new URL('http://x/join'));
  assert.equal(weakRes.status, 400, 'a weak password was accepted');

  const mismatchRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ confirm: 'Rafiq2026other' }), {}), mismatchRes, new URL('http://x/join'));
  assert.equal(mismatchRes.status, 400, 'two different passwords were accepted');

  const joinRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form(), {}), joinRes, new URL('http://x/join'));
  assert.equal(joinRes.status, 201, 'the signup failed');
  const { rows: joinRows } = await query("SELECT id, role, status, web_username FROM users WHERE lower(web_username) = 'sara_test'");
  const joinMember = joinRows[0];
  assert.ok(joinMember, 'the account does not exist');
  assert.equal(joinMember.status, 'pending', 'the account was made active without approval');
  assert.equal(joinMember.role, 'member', 'the new account is not a member');
  assert.equal(await auth.hasPassword(joinMember.id), true, 'the password is not saved');

  const dupRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ name: 'Someone else' }), {}), dupRes, new URL('http://x/join'));
  assert.equal(dupRes.status, 409, 'a duplicate username was accepted');

  const pendingLogin = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'sara_test', password: 'Rafiq2026pass' }).toString(), {}),
    pendingLogin,
    new URL('http://x/login'),
  );
  assert.equal(pendingLogin.status, 403, 'a pending account could sign in');
  assert.ok(/waiting for approval/i.test(pendingLogin.body), 'the waiting message is not shown');

  const pendingAdmin = fakeRes();
  await find('GET', '/web/admin').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(await auth.createSession(joinMember.id))}` }),
    pendingAdmin,
    new URL('http://x/web/admin'),
  );
  assert.ok([303, 404].includes(pendingAdmin.status), 'a pending account reached the admin page');

  const adminListRes = fakeRes();
  await find('GET', '/web/admin').handler(fakeReq('', { cookie: sessionCookieHeader }), adminListRes, new URL('http://x/web/admin'));
  assert.ok(adminListRes.body.includes('sara_test') || adminListRes.body.includes('Sara'), 'the new request is not shown to the owner');

  const approveRes = fakeRes();
  await find('POST', '/web/admin/member').handler(
    fakeReq(new URLSearchParams({ id: String(joinMember.id), status: 'active', csrf: csrfValue }).toString(), { cookie: withCookies }),
    approveRes,
    new URL('http://x/web/admin/member'),
  );
  assert.equal(approveRes.status, 303, 'the approval failed');
  const { rows: approved } = await query('SELECT status FROM users WHERE id = $1', [joinMember.id]);
  assert.equal(approved[0].status, 'active', 'the account was not activated');

  const activeLogin = fakeRes();
  await find('POST', '/login').handler(
    fakeReq(new URLSearchParams({ username: 'sara_test', password: 'Rafiq2026pass' }).toString(), {}),
    activeLogin,
    new URL('http://x/login'),
  );
  assert.equal(activeLogin.status, 303, 'signing in after approval failed');

  const { joinRateLimited, resetJoinAttempts } = await import('../src/web/join.js');
  resetJoinAttempts();
  for (let i = 0; i < 5; i += 1) {
    const r = fakeRes();
    await find('POST', '/join').handler(fakeReq(form({ username: `spam${i}`, name: 'Spam' }), { 'x-forwarded-for': '203.0.113.9' }), r, new URL('http://x/join'));
  }
  assert.equal(joinRateLimited('203.0.113.9'), true, 'the attempt limit does not work');
  const blockedRes = fakeRes();
  await find('POST', '/join').handler(fakeReq(form({ username: 'spam9', name: 'Spam' }), { 'x-forwarded-for': '203.0.113.9' }), blockedRes, new URL('http://x/join'));
  assert.equal(blockedRes.status, 429, 'the extra attempt went through');
  resetJoinAttempts();
  ok('the public signup is protected (bot trap, attempt limit, owner approval)');

  console.log('112) two dummy accounts: nothing leaks between them');
  const { resolveUser: resolveNew } = await import('../src/users.js');
  const userA = await resolveNew({ chatId: 'vip-A-1001', displayName: 'Salma' });
  const userB = await resolveNew({ chatId: 'vip-B-2002', displayName: 'Karim' });
  assert.equal(userA.status, 'pending');
  assert.equal(userB.status, 'pending');
  await query("UPDATE users SET status = 'active' WHERE id = ANY($1)", [[userA.id, userB.id]]);
  const A = { ...userA, status: 'active' };
  const B = { ...userB, status: 'active' };

  const { notesTool } = await import('../src/tools/notes.js');
  await notesTool({ action: 'save', title: 'Salma data', body: 'Salma card number 4111' }, A);
  const searchAsB = await notesTool({ action: 'search', query: 'Salma' }, B);
  assert.equal(searchAsB.count, 0, 'Karim saw Salma note');
  const searchAsA = await notesTool({ action: 'search', query: 'card' }, A);
  assert.equal(searchAsA.count, 1, 'Salma cannot see her own note');

  const { setReminder } = await import('../src/tools/reminders.js');
  await setReminder({ text: 'Salma secret reminder', minutes_from_now: 30 }, A);
  const { listReminders } = await import('../src/manage.js');
  const remindersB = await listReminders(B.id);
  assert.equal(remindersB.length, 0, 'Karim saw Salma reminder');

  const { loadHistory } = await import('../src/agent.js');
  const historyB = await loadHistory(B.id);
  assert.ok(!historyB.some((m) => String(m.content).includes('4111')), 'Salma history showed up for Karim');

  const { systemPrompt } = await import('../src/agent.js');
  const promptB = await systemPrompt(B, '', 'telegram');
  assert.ok(promptB.includes('Never give them any information about'), 'the no-leak rule is not in the member prompt');
  assert.ok(!promptB.includes('personal assistant of Owner'), 'the owner identity line shows in the member prompt');
  assert.ok(!promptB.includes('personal assistant of the owner'), 'the member prompt calls itself the owner assistant');
  const promptOwner = await systemPrompt(ownerRow, '', 'telegram');
  assert.ok(promptOwner.includes('personal assistant of Owner') && promptOwner.includes('The person talking to you now is '), 'the owner prompt changed by mistake');
  // Rafiq must get the owner knowledge from the owner prompt, and it must not leak to the member.
  assert.ok(promptOwner.includes('Replace this block with your own company facts'), 'the owner knowledge is not in the owner prompt');
  assert.ok(promptOwner.includes('## Example company'), 'the company block is not in the owner prompt');
  assert.ok(!promptB.includes('Replace this block with your own company facts'), 'the owner knowledge leaked into the member prompt');

  const { limitFor } = await import('../src/usage.js');
  assert.equal(limitFor('messages', B), 60, 'the daily message limit is not set for the member');
  assert.equal(limitFor('searches', B), 10);
  assert.equal(limitFor('messages', ownerRow), Infinity, 'the owner is no longer exempt from the limit');

  const { setMemberStatus } = await import('../src/members.js');
  await setMemberStatus(ownerRow.id, userB.id, 'suspended');
  const afterSuspend = await resolveNew({ chatId: 'vip-B-2002', displayName: 'Karim' });
  assert.equal(afterSuspend.status, 'suspended', 'the suspension does not work on Telegram');
  ok('two dummy accounts: notes, reminders, history and prompts are fully isolated, and the usage limits work');

  console.log('113) an expense said in words: the category is asked about and saved from the button');
  const { setCategory, topCategories, addPending } = await import('../src/expenses.js');
  const catOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const draft = await addPending(catOwner.id, { amount: 120, category: 'other', note: 'a test' });
  assert.equal(draft.category, 'other');
  const recat = await setCategory(catOwner.id, draft.id, 'food');
  assert.equal(recat.category, 'food', 'the category did not change');
  const otherUser = (await query("SELECT * FROM users WHERE role = 'member' ORDER BY id LIMIT 1")).rows[0];
  if (otherUser) {
    const stolen = await setCategory(otherUser.id, draft.id, 'transport');
    assert.equal(stolen, null, 'another member could change the category of an expense that is not theirs');
  }
  await query("UPDATE expenses SET status = 'confirmed' WHERE id = $1", [draft.id]);
  const top = await topCategories(catOwner.id, 5);
  assert.ok(top.some((r) => r.category === 'food'), 'the repeated category is not in the suggestions');
  ok('the category only changes on a draft, nobody can change another user expense, and the suggestions learn from repetition');

  console.log('114) settings from the chat: language and theme are saved on the account');
  const { settingsTool } = await import('../src/tools/settings.js');
  const { setPreferences } = await import('../src/users.js');
  const prefOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const setAr = await settingsTool({ lang: 'arabic', theme: 'night' }, prefOwner);
  assert.equal(setAr.ok, true, 'the settings tool rejected the request');
  const { rows: prefRows } = await query('SELECT lang, theme FROM users WHERE id = $1', [prefOwner.id]);
  assert.equal(prefRows[0].lang, 'ar', 'the language was not saved');
  assert.equal(prefRows[0].theme, 'dark', 'the theme was not saved');
  const badPref = await settingsTool({ lang: 'klingon' }, prefOwner);
  assert.equal(badPref.ok, false, 'a wrong value was accepted');
  const { rows: afterBad } = await query('SELECT lang FROM users WHERE id = $1', [prefOwner.id]);
  assert.equal(afterBad[0].lang, 'ar', 'a wrong value changed the setting');
  const reset = await setPreferences(prefOwner.id, { lang: 'en', theme: 'light' });
  assert.equal(reset.lang, 'en');
  ok('language and theme change from the chat and are saved on the account');

  console.log('115) voice from the web page: a recording is uploaded, transcribed and answered');
  const voiceSession = await auth.createSession(ownerRow.id);
  const voicePage = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(voiceSession)}` }),
    voicePage,
    new URL('http://x/web/chat'),
  );
  const voiceCsrf = decodeURIComponent(String(voicePage.headers['set-cookie'] || '').split(';')[0].split('=')[1] || '');
  assert.ok(voiceCsrf.length > 10, 'there is no CSRF token for the chat page');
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
  assert.equal(voiceRes.status, 200, 'the voice route does not return 200');
  const voiceBody = JSON.parse(voiceRes.body);
  assert.equal(voiceBody.ok, true, 'the voice was rejected');
  assert.ok(String(voiceBody.transcript || '').trim().length > 0, 'the transcript is not returned to the client');
  const { rows: voiceRows } = await query(
    "SELECT role, content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 4",
    [ownerRow.id],
  );
  assert.ok(
    voiceRows.some((r) => r.role === 'user' && String(r.content).includes(String(voiceBody.transcript).slice(0, 12))),
    'the voice message was not saved in the conversation',
  );
  assert.ok(voiceRows.some((r) => r.role === 'assistant'), 'there is no reply to the voice note');
  const badVoice = fakeRes();
  await find('POST', '/web/chat/voice').handler(
    fakeReq(new URLSearchParams({ csrf: 'wrong', audio: 'AAAA' }).toString(), {
      cookie: `rafiq_session=${encodeURIComponent(voiceSession)}`,
    }),
    badVoice,
    new URL('http://x/web/chat/voice'),
  );
  assert.equal(badVoice.status, 400, 'a request without CSRF was accepted');
  ok('web voice is transcribed, saved and answered, and protected by CSRF');

  console.log('116) images: a 413 moves to another provider, big images shrink, and editing photos of people is refused');
  const llmRetryMod = await import('../src/llm/index.js');
  assert.equal(llmRetryMod.isRetryable(new Error('groq 413: Request too large')), true, 'a 413 is not retried on another provider');
  assert.equal(llmRetryMod.marksProviderDown(new Error('groq 413: Request too large')), false, 'a 413 counts the provider as down');
  assert.equal(llmRetryMod.isRetryable(new Error('groq 400: bad request')), false, 'a 400 was retried by mistake');
  assert.equal(llmRetryMod.marksProviderDown(new Error('groq 429: rate limit')), true, 'a 429 does not count the provider as down');

  const { shrinkImage, MAX_IMAGE_BYTES } = await import('../src/media.js');
  const bigJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(MAX_IMAGE_BYTES + 50_000, 7), Buffer.from([0xff, 0xd9])]);
  const small = await shrinkImage(bigJpeg);
  assert.ok(small.length <= bigJpeg.length, 'the shrink made the image bigger');
  const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.equal(await shrinkImage(tiny), tiny, 'a small image was changed for no reason');

  const { systemPrompt: imagePromptFn } = await import('../src/agent.js');
  const imagePrompt = await imagePromptFn(ownerRow, '', 'telegram');
  assert.ok(imagePrompt.includes('edit_photo'), 'the photo edit path is not in the prompt');
  assert.ok(imagePrompt.includes('I cannot edit this photo right now'), 'the plain refusal wording is missing');
  assert.ok(imagePrompt.includes('two short lines'), 'the short-reply rule is missing');
  assert.ok(imagePrompt.includes('AI markers'), 'the rule against promising no AI markers is missing');
  const imageToolDef = (await import('../src/tools/index.js')).toolDefinitions.find((d) => d.name === 'make_image');
  assert.ok(imageToolDef.description.includes('edit_photo'), 'the image tool description does not point to editing');
  ok('a 413 moves to another provider, images shrink, and the photo edit path is recorded in the prompt and the tool');

  console.log('118) chat media: the photo and the voice note are saved and shown on the web');
  const { saveMedia, getMedia, parseMediaMarker } = await import('../src/media-store.js');
  const mediaOwner = (await query("SELECT * FROM users WHERE role = 'owner' LIMIT 1")).rows[0];
  const voiceId = await saveMedia(mediaOwner.id, { kind: 'voice', mime: 'audio/ogg', bytes: Buffer.from('OggS-test-voice') });
  const photoId = await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  assert.ok(voiceId && photoId, 'the media was not saved');
  const storedMedia = await getMedia(mediaOwner.id, voiceId);
  assert.equal(storedMedia.mime, 'audio/ogg');
  const mediaMarkerParsed = parseMediaMarker(`[[media:${voiceId}:voice]]the transcript text`);
  assert.equal(mediaMarkerParsed.id, voiceId);
  assert.equal(mediaMarkerParsed.kind, 'voice');
  assert.equal(mediaMarkerParsed.rest, 'the transcript text');

  const mediaSession = await auth.createSession(mediaOwner.id);
  const mediaRes = fakeRes();
  await find('GET', '/web/media').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(mediaSession)}` }),
    mediaRes,
    new URL(`http://x/web/media/${voiceId}`),
  );
  assert.equal(mediaRes.status, 200, 'the media route does not answer');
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
    assert.equal(denied.status, 404, 'another member could read media that is not theirs');
  }

  await q2("UPDATE messages SET content = $2 WHERE id = (SELECT id FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1)",
    [mediaOwner.id, `[[media:${photoId}:photo]]📷 a photo`]);
  const chatWithMedia = fakeRes();
  await find('GET', '/web/chat').handler(
    fakeReq('', { cookie: `rafiq_session=${encodeURIComponent(mediaSession)}` }),
    chatWithMedia,
    new URL('http://x/web/chat'),
  );
  assert.ok(chatWithMedia.body.includes(`/web/media/${photoId}`), 'the photo is not shown in the chat');
  assert.ok(chatWithMedia.body.includes('class="chat-photo"'), 'the photo is not in an image tag');
  ok('photos and voice notes are saved, shown in the chat, and nobody sees another user media');

  console.log('119) an old photo is uploaded with the new message that refers to it');
  const photoBytes2 = Buffer.from([0xff, 0xd8, 0x41, 0x42, 0xff, 0xd9]);
  const photoMediaId = await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: photoBytes2 });
  assert.ok(photoMediaId, 'the photo was not saved');
  geminiCalls.length = 0;
  geminiQueue.push({ text: 'I saw your photo, but I cannot make it look like you.' });
  await processUpdate(say(9301, OWNER_CHAT, 'edit this photo of me and put different clothes on it'));
  const followUp = geminiCalls.find((c) => JSON.stringify(c.contents || []).includes('image/jpeg'));
  assert.ok(followUp, 'the old photo was not uploaded with the new message');
  ok('when the user refers to an old photo, it is uploaded to the model with the new message');

  console.log('120) photo edit: the photo goes to the model as a reference and the result comes back in the chat');
  const editPhotoBytes = Buffer.from([0xff, 0xd8, 0x41, 0x42, 0x43, 0xff, 0xd9]);
  await saveMedia(mediaOwner.id, { kind: 'photo', mime: 'image/jpeg', bytes: editPhotoBytes });
  const defs = (await import('../src/tools/index.js')).toolDefinitions.map((d) => d.name);
  assert.ok(defs.includes('edit_photo'), 'the photo edit tool is not offered to the model');
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'make the shirt blue' } }] });
  geminiQueue.push({ text: 'Here is the edited photo.' });
  cfImageCalls.length = 0;
  await processUpdate(say(9302, OWNER_CHAT, 'edit my clothes and make them a blue shirt'));
  assert.equal(cfImageCalls.length, 1, `the model was called ${cfImageCalls.length} times`);
  const editCall = cfImageCalls[0];
  assert.ok(String(editCall.contentType).startsWith('multipart/form-data'), 'the request is not multipart');
  assert.ok(editCall.path.includes('flux-2-klein-4b'), 'the primary model is not the one called');
  assert.ok(editCall.body.includes('input_image_0'), 'the reference photo is not in the request');
  assert.ok(editCall.body.includes('make the shirt blue'), 'the prompt is not in the request');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('the edited photo')));
  const editedRow = (await query("SELECT content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [mediaOwner.id])).rows[0];
  assert.match(String(editedRow.content), /^\[\[media:\d+:photo\]\]/, 'the edited photo is not recorded as chat media');
  ok('the reference photo went to the model and the edited photo came back in the chat');

  console.log('121) photo edit: the quota is used up, so there is no claim of an edit');
  cfImageFails = 1;
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'make it nighttime' } }] });
  geminiQueue.push({ text: 'I cannot edit this photo right now. Would you like a new scene image from your description?' });
  const beforeQuota = cfImageCalls.length;
  await processUpdate(say(9303, OWNER_CHAT, 'make the photo nighttime'));
  assert.equal(cfImageCalls.length, beforeQuota + 1, 'the attempt was not sent to the model');
  const quotaRow = (await query("SELECT content FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [mediaOwner.id])).rows[0];
  assert.ok(!String(quotaRow.content).startsWith('[[media:'), 'an edited photo was recorded even though the quota was used up');
  assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('I cannot edit this photo right now')));
  ok('when the quota runs out: an honest reply with no image and no claim of an edit');

  console.log('122) photo edit: a daily limit per user');
  const toolsApi = await import('../src/tools/index.js');
  const capUser = { id: mediaOwner.id, chat_id: OWNER_CHAT, role: 'owner', timezone: 'Africa/Cairo' };
  const usageApi = await import('../src/usage.js');
  const usedNow = Number((await usageApi.usageToday(mediaOwner.id, 'Africa/Cairo')).image_edits || 0);
  const configMod = (await import('../src/config.js')).config;
  const savedCap = configMod.limits.imageEdits;
  configMod.limits.imageEdits = usedNow + 1;
  cfImageCalls.length = 0;
  const firstEdit = await toolsApi.runTool('edit_photo', { prompt: 'make the background the sea' }, capUser);
  assert.equal(firstEdit.ok, true, `the first edit failed: ${firstEdit.error}`);
  const secondEdit = await toolsApi.runTool('edit_photo', { prompt: 'make the background a mountain' }, capUser);
  assert.equal(secondEdit.ok, false);
  assert.equal(secondEdit.errorKind, 'quota');
  assert.equal(cfImageCalls.length, 1, 'the request repeated after the limit was used up');
  configMod.limits.imageEdits = savedCap;
  ok('the daily limit per user blocks the extra requests');

  console.log('123) photo edit: there is no reference photo');
  const noPhotoUser = (await query("SELECT id FROM users WHERE role <> 'owner' ORDER BY id DESC LIMIT 1")).rows[0];
  if (noPhotoUser) {
    const res = await toolsApi.runTool('edit_photo', { prompt: 'change the clothes' }, { id: noPhotoUser.id, chat_id: MEMBER_CHAT, role: 'member', timezone: 'Africa/Cairo' });
    assert.equal(res.ok, false);
    assert.equal(res.errorKind, 'no-photo');
    ok('without a reference photo the tool refuses and does not invent an image');
  }

  console.log('124) photo edit: the model is missing, so it falls back to the backup model');
  cfImageMissing = 1;
  cfImageCalls.length = 0;
  geminiQueue.push({ toolCalls: [{ name: 'edit_photo', args: { prompt: 'make the background the sea' } }] });
  geminiQueue.push({ text: 'Here you go.' });
  await processUpdate(say(9304, OWNER_CHAT, 'edit the background and make it the sea'));
  assert.equal(cfImageCalls.length, 2, `the number of attempts is ${cfImageCalls.length}`);
  assert.ok(cfImageCalls[0].path.includes('flux-2-klein-4b'), 'the primary model is not first');
  assert.ok(String(cfImageCalls[0].contentType).startsWith('multipart/form-data'), 'the primary request is not multipart');
  assert.ok(cfImageCalls[1].path.includes('flux-3-image-klein'), 'the backup model is not second');
  assert.ok(String(cfImageCalls[1].contentType).startsWith('application/json'), 'the backup request is not JSON');
  const fbBody = JSON.parse(cfImageCalls[1].body);
  assert.ok(Array.isArray(fbBody.images) && fbBody.images[0], 'the image is not in the backup request');
  ok('when the primary model returns 404, the backup model is tried with multipart');

  console.log('125) photo edit: Cloudflare rejected the result, so it is a refusal not a failure');
  cfImageFlagged = 3;
  cfImageCalls.length = 0;
  const flagged = await toolsApi.runTool('edit_photo', { prompt: 'make it not look AI generated' }, capUser);
  assert.equal(flagged.ok, false);
  assert.equal(flagged.errorKind, 'refused');
  assert.equal(cfImageCalls.length, 1, 'the attempts did not stop at the refusal');
  ok('a Cloudflare content refusal reads as a refusal and stops the attempts');

  console.log(`\nAll tests passed (${results.length})`);
  { const auto = await import('../src/automations.js'); const guard = await import('../src/automation-context.js'); assert.equal(guard.automationToolAllowed('run_code', {}), false, 'code was allowed'); assert.equal(guard.automationToolAllowed('send_file', {}), false, 'sending was allowed'); assert.equal(guard.automationToolAllowed('notes', { action: 'save' }), false, 'writing a note was allowed'); assert.equal(guard.automationToolAllowed('notes', { action: 'search' }), true, 'reading notes was blocked'); const made = await auto.createAutomation(ownerRow.id, { title: 'a test', message: 'the automation test message', every: 'daily', atTime: '00:01' }); assert.equal(made.ok, true, 'the automation was not created'); const t1 = await auto.tickAutomations(new Date()); assert.ok(t1.sent.includes(made.automation.id), 'it did not send at its time'); assert.ok(textsTo(OWNER_CHAT).some((t) => t.includes('the automation test message')), 'the message did not arrive'); const t2 = await auto.tickAutomations(new Date()); assert.equal(t2.sent.includes(made.automation.id), false, 'it sent twice'); await auto.deleteAutomation(ownerRow.id, made.automation.id); ok('an automation sends once and its tools are read-only'); { const zlib = await import('node:zlib'); const { pdfToText } = await import('../src/pdf-text.js'); const NL = String.fromCharCode(10); const zc = zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td (Total 1250 EGP for Owner contract number 77 dated 20 December 2026) Tj ET', 'latin1')); const pdf = Buffer.concat([Buffer.from('%PDF-1.4' + NL + '1 0 obj' + NL + '<</Length ' + zc.length + '/Filter/FlateDecode>>' + NL + 'stream' + NL, 'latin1'), zc, Buffer.from(NL + 'endstream' + NL + 'endobj' + NL + '%%EOF' + NL, 'latin1')]); const ex = pdfToText(pdf); assert.ok(ex.ok && ex.text.includes('1250'), 'the text was not extracted from the PDF'); ok('extracting text from a compressed PDF works'); }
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



