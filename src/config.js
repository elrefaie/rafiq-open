// All settings come from environment variables, so the same code runs locally, on Railway
// and on a private server later with no change to the code.
process.env.TZ = process.env.TZ || 'Africa/Cairo';

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function list(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const databaseUrl = process.env.DATABASE_URL || '';

export const config = {
  port: num(process.env.PORT, 3000),
  // On a server behind Caddy or nginx keep it 127.0.0.1 so the port is not exposed to the world
  host: process.env.RF_HOST || '0.0.0.0',
  timezone: process.env.TZ,
  ownerName: process.env.RF_OWNER_NAME || 'Owner',
  databaseUrl,
  databaseSsl:
    process.env.RF_PGSSL === 'true' ||
    process.env.RF_PGSSL === '1' ||
    /sslmode=require/.test(databaseUrl) ||
    /neon\.tech|supabase\.co|render\.com|amazonaws\.com/.test(databaseUrl),
  // Railway: RAILWAY_PUBLIC_DOMAIN - Render: RENDER_EXTERNAL_URL - any other host: RF_PUBLIC_URL
  publicUrl: (
    process.env.RF_PUBLIC_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
    process.env.RENDER_EXTERNAL_URL ||
    ''
  ).replace(/\/$/, ''),
  adminToken: process.env.RF_ADMIN_TOKEN || '',
  // The account owner names as they appear in meeting transcripts (all point at the same person).
  ownerAliases: list(process.env.RF_OWNER_ALIASES).length
    ? list(process.env.RF_OWNER_ALIASES)
    // Public copy: put your own names here, for example ['Your Name', 'Owner'], or set RF_OWNER_ALIASES.
    : [],
  // Meetings: the Gemini model that transcribes and analyses. By default the same model family
  // Rafiq runs on, and it can be changed from an environment variable with no code change.
  meeting: {
    model: process.env.RF_MEETING_MODEL || process.env.RF_GEMINI_MODEL || 'gemini-3.5-flash-lite',
  },
  telegram: {
    token: process.env.RF_TELEGRAM_BOT_TOKEN || '',
    webhookSecret: process.env.RF_TELEGRAM_WEBHOOK_SECRET || '',
    apiBase: (process.env.RF_TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
    // If set, an owner is registered from the start. If empty, the first chat that runs /start becomes the owner.
    ownerChatId: (process.env.RF_OWNER_CHAT_ID || '').trim(),
    // Valid invite codes (each code is used once). Empty means the bot is closed to the owner only.
    inviteCodes: list(process.env.RF_INVITE_CODES),
  },
  llm: {
    provider: (process.env.RF_MODEL_PROVIDER || 'gemini').toLowerCase(),
    gemini: {
      apiKey: process.env.RF_GEMINI_API_KEY || '',
      model: process.env.RF_GEMINI_MODEL || 'gemini-3.5-flash-lite',
      baseUrl: (process.env.RF_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''),
    },
    openai: {
      apiKey: process.env.RF_OPENAI_API_KEY || '',
      model: process.env.RF_OPENAI_MODEL || 'gpt-4o-mini',
      baseUrl: (process.env.RF_OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    },
    // Two free OpenAI-compatible providers, using the same adapter
    groq: {
      apiKey: process.env.RF_GROQ_API_KEY || '',
      model: process.env.RF_GROQ_MODEL || 'qwen/qwen3.8-27b',
      // Groq quotas are per model, so each model here is its own quota layer.
      models: (process.env.RF_GROQ_MODELS
        || 'qwen/qwen3.8-27b,openai/gpt-oss-120b,openai/gpt-oss-20b,allam-2-7b')
        .split(',').map((m) => m.trim()).filter(Boolean),
      // Audio transcription fallback: used only if Gemini returns 429 or fails.
      transcribeModel: process.env.RF_GROQ_TRANSCRIBE_MODEL || 'whisper-large-v3',
      baseUrl: (process.env.RF_GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    },
    // Cloudflare Workers AI: also OpenAI compatible, but the URL carries an account id
    // and 10,000 Neurons a day free on the Workers Free plan.
    cloudflare: {
      apiKey: process.env.RF_CLOUDFLARE_API_TOKEN || '',
      accountId: process.env.RF_CLOUDFLARE_ACCOUNT_ID || '',
      model: process.env.RF_CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      models: (process.env.RF_CLOUDFLARE_MODELS || '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
        .split(',').map((m) => m.trim()).filter(Boolean),
      baseUrl: (process.env.RF_CLOUDFLARE_BASE_URL
        || `https://api.cloudflare.com/client/v4/accounts/${process.env.RF_CLOUDFLARE_ACCOUNT_ID || 'none'}/ai/v1`)
        .replace(/\/$/, ''),
    },
    // GitHub Models: free with a GitHub token that has models:read.
    githubModels: {
      apiKey: process.env.RF_GITHUB_MODELS_TOKEN || '',
      model: process.env.RF_GITHUB_MODELS_MODEL || 'openai/gpt-4o-mini',
      models: (process.env.RF_GITHUB_MODELS_MODELS || 'openai/gpt-4o-mini')
        .split(',').map((m) => m.trim()).filter(Boolean),
      baseUrl: (process.env.RF_GITHUB_MODELS_BASE_URL || 'https://models.github.ai/inference')
        .replace(/\/$/, ''),
    },
    openrouter: {
      apiKey: process.env.RF_OPENROUTER_API_KEY || '',
      model: process.env.RF_OPENROUTER_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b:free',
      baseUrl: (process.env.RF_OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    },
    // NVIDIA NIM (build.nvidia.com): a free key with no card, OpenAI compatible.
    // Nemotron 3 Ultra 550B-A55B: context up to a million tokens, but we set a smaller limit so a
    // large request does not go to a small provider and waste an attempt.
    nvidia: {
      apiKey: process.env.RF_NVIDIA_API_KEY || '',
      model: process.env.RF_NVIDIA_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
      models: (process.env.RF_NVIDIA_MODELS || 'nvidia/nemotron-3-ultra-550b-a55b')
        .split(',').map((m) => m.trim()).filter(Boolean),
      baseUrl: (process.env.RF_NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, ''),
    },
  },
  // Images: Pollinations is free and needs no key.
  images: {
    baseUrl: (process.env.RF_IMAGES_BASE_URL || 'https://image.pollinations.ai/prompt')
      .replace(/\/$/, ''),
  },
  // Web search: Tavily is free at 1000 credits a month (a basic search is one credit).
  search: {
    tavilyKey: process.env.RF_TAVILY_API_KEY || '',
    baseUrl: (process.env.RF_TAVILY_BASE_URL || 'https://api.tavily.com').replace(/\/$/, ''),
  },
  // Reading any link: r.jina.ai is free and needs no key, and turns the page into text.
  links: {
    readerBase: (process.env.RF_LINK_READER_BASE || 'https://r.jina.ai').replace(/\/$/, ''),
  },
  // The conversation summary refreshes every N messages and is injected into the prompt.
  summaryEveryMessages: Number(process.env.RF_SUMMARY_EVERY || 30),
  // Business news: RSS feeds plus a strict filter on plastics, the dollar and energy.
  news: {
    // Sources: Youm7 (general breaking news) plus Enterprise (business).
    // youm7 was removed because it started answering 301 to an HTML page instead of RSS (news stopped for 3 days).
    feeds: (process.env.RF_NEWS_FEEDS
      || 'https://www.almasryalyoum.com/rss/rssfeed,https://enterprise.press/feed/')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // Extra sources: Enterprise now 301s to enterpriseam.com and the feed there is empty
    // (zero items) since 12-23. The EGX and Amwal El Ghad feeds work and are business focused, and they are added in
    // the scheduler on top of any feeds set in the environment (RF_NEWS_FEEDS), not instead of them.
    extraFeeds: (process.env.RF_NEWS_EXTRA_FEEDS
      || 'https://www.alborsaanews.com/feed,https://www.amwalalghad.com/feed')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // Send check: every 10 minutes so the first message after 07:55 goes out quickly.
    checkMinutes: Number(process.env.RF_NEWS_CHECK_MINUTES || 10),
    // Feed reading: every hour, so we do not hammer the sites with requests.
    fetchMinutes: Number(process.env.RF_NEWS_FETCH_MINUTES || 60),
    keywords: (process.env.RF_NEWS_KEYWORDS
      || 'plastic,polymer,petrochemicals,naphtha,resin,raw materials,pp,pe,pvc,pet,dollar,exchange rate,central bank,energy,electricity,petroleum')
      .split(',').map((w) => w.trim()).filter(Boolean),
  },
  // Audio: Gemini TTS with the Achird voice for the news message. If RF_TTS_MODEL is empty
  // we discover a TTS model from the Gemini model list at runtime.
  // Semantic memory: an embeddings model from Gemini (discovered at runtime if empty)
  // and the vector dimensions must match the vector column in the database.
  embedding: {
    model: process.env.RF_EMBED_MODEL || '',
    dim: Number(process.env.RF_EMBED_DIM || 768),
  },
  tts: {
    model: process.env.RF_TTS_MODEL || '',
    voice: process.env.RF_TTS_VOICE || 'Achird',
  },
  // Freelance project watch: free RSS, a check every 12 minutes, and a filter on the owner work.
  jobs: {
    rssUrl: process.env.RF_JOBS_RSS_URL || 'https://mostaql.com/rss',
    checkMinutes: Number(process.env.RF_JOBS_CHECK_MINUTES || 12),
    keywords: (process.env.RF_JOBS_KEYWORDS
      || 'apex,oracle,pl/sql,plsql,erp,zatca,invoice,next.js,nextjs,react')
      .split(',').map((w) => w.trim()).filter(Boolean),
  },
  // Video: two free providers. The keys come from the vault, and the URLs can be changed
  // so the tests can run a fake server instead of the network.
  video: {
    fablunKey: process.env.RF_FABLUN_API_KEY || '',
    fablunBaseUrl: (process.env.RF_FABLUN_BASE_URL || 'https://fablun.com/api/v3').replace(/\/$/, ''),
    siliconflowKey: process.env.RF_SILICONFLOW_API_KEY || '',
    siliconflowBaseUrl: (process.env.RF_SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1').replace(/\/$/, ''),
    json2videoKey: process.env.RF_JSON2VIDEO_API_KEY || '',
    json2videoBaseUrl: (process.env.RF_JSON2VIDEO_BASE_URL || 'https://api.json2video.com/v2').replace(/\/$/, ''),
    // The longest we wait for a render before telling the user it is still running
    waitSeconds: num(process.env.RF_VIDEO_WAIT_SECONDS, 180),
    // How often we poll the render (5 seconds by default, the tests shorten it)
    pollMs: num(process.env.RF_VIDEO_POLL_MS, 5000),
  },
  notesDir: process.env.RF_NOTES_DIR || './data/notes',
  // Daily quotas per user (the owner is exempt). Zero means no limit.
  limits: {
    messages: num(process.env.RF_LIMIT_MESSAGES, 60),
    searches: num(process.env.RF_LIMIT_SEARCHES, 10),
    images: num(process.env.RF_LIMIT_IMAGES, 10),
    // Editing an existing image (Cloudflare) counts for every user including the owner,
    // so one user does not burn the daily 10,000 Neurons.
    imageEdits: num(process.env.RF_LIMIT_IMAGE_EDITS, 20),
    videos: num(process.env.RF_LIMIT_VIDEOS, 2),
  },
  // Editing code from chat: off by default, and when on it pushes a branch and opens a PR
  // only - merging is the owner hand, there is no auto-merge.
  // The owner web username (set on the account at runtime).
  ownerUsername: process.env.RF_OWNER_USERNAME || 'owner_test',
  // Provider health: how long a failed provider stays out, and the longest single attempt.
  llmHealth: {
    cooldownMinutes: num(process.env.RF_LLM_COOLDOWN_MINUTES, 15),
    attemptTimeoutMs: num(process.env.RF_LLM_ATTEMPT_TIMEOUT_MS, 25_000),
  },
  selfEdit: {
    enabled: String(process.env.RF_SELF_EDIT || '').toLowerCase() === 'on',
    // A separate database for tests. If empty, the test gate closes and nothing merges.
    gateDatabaseUrl: process.env.RF_GATE_DATABASE_URL || '',
    // 'local' = tests inside the service, 'actions' = on GitHub Actions. The free
    // plan on Render cannot carry running the tests inside the same container.
    gateMode: (process.env.RF_GATE_MODE || 'local').toLowerCase(),
    // The longest we wait for the GitHub test result before closing the edit.
    gateWaitMinutes: num(process.env.RF_GATE_WAIT_MINUTES, 20),
  },
  // The continuous development loop: one improvement at a time, a test gate, a merge, and automatic rollback.
  improve: {
    enabled: String(process.env.RF_IMPROVE || 'on').toLowerCase() === 'on',
    intervalHours: num(process.env.RF_IMPROVE_INTERVAL_HOURS, 6),
    // After a failed attempt (tests or model) we retry after this interval instead of 6 hours.
    retryMinutes: num(process.env.RF_IMPROVE_RETRY_MINUTES, 10),
    // How long we watch after deploy before judging the improvement.
    observeMinutes: num(process.env.RF_IMPROVE_OBSERVE_MINUTES, 15),
    digestAt: process.env.RF_IMPROVE_DIGEST_AT || '21:00',
  },
  // Google sign-in: off until the client is set. Allowed emails are explicit.
  google: {
    clientId: process.env.RF_GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.RF_GOOGLE_CLIENT_SECRET || '',
    ownerEmail: process.env.RF_OWNER_EMAIL || '',
    allowedEmails: (process.env.RF_GOOGLE_ALLOWED_EMAILS || process.env.RF_OWNER_EMAIL || '')
      .split(',').map((v) => v.trim()).filter(Boolean),
    tokenUrl: process.env.RF_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    tokenInfoUrl: process.env.RF_GOOGLE_TOKENINFO_URL || 'https://oauth2.googleapis.com/tokeninfo',
  },
  // Daily backup time (Cairo time). Empty means disabled.
  backupAt: process.env.RF_BACKUP_AT || '03:30',
  historyLimit: num(process.env.RF_HISTORY_LIMIT, 60),
  maxToolSteps: num(process.env.RF_MAX_TOOL_STEPS, 12),
  // Max length of a single reply. 1500 was far too small for any real code.
  maxOutputTokens: num(process.env.RF_MAX_OUTPUT_TOKENS, 8192),
  // GitHub: one repository only, and a fine-grained token with contents + pull requests.
  github: {
    token: process.env.RF_GITHUB_TOKEN || '',
    repo: process.env.RF_GITHUB_REPO || '',
    baseBranch: process.env.RF_GITHUB_BASE_BRANCH || 'main',
    apiUrl: (process.env.RF_GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
  },
  // Isolated code execution (Judge0 CE, free with no key)
  codeApiUrl: (process.env.RF_CODE_API_URL || 'https://ce.judge0.com').replace(/\/$/, ''),
  codeTimeoutMs: num(process.env.RF_CODE_TIMEOUT_MS, 30_000),
  dailySummaryAt:
    process.env.RF_DAILY_SUMMARY_AT === undefined ? '21:00' : String(process.env.RF_DAILY_SUMMARY_AT).trim(),
  schedulerIntervalSeconds: num(process.env.RF_SCHEDULER_INTERVAL_SECONDS, 30),
};

export function missingConfig() {
  const missing = [];
  if (!config.databaseUrl) missing.push('DATABASE_URL');
  if (!config.telegram.token) missing.push('RF_TELEGRAM_BOT_TOKEN');
  // Routing falls back to any configured provider, so one key is enough.
  const anyModelKey = [
    config.llm.gemini.apiKey,
    config.llm.openai.apiKey,
    config.llm.groq.apiKey,
    config.llm.openrouter.apiKey,
  ].some(Boolean);
  if (!anyModelKey) missing.push('at least one model key (RF_GEMINI_API_KEY or another)');
  return missing;
}

export function activeModel() {
  return config.llm.provider === 'openai'
    ? `${config.llm.provider}/${config.llm.openai.model}`
    : `${config.llm.provider}/${config.llm.gemini.model}`;
}