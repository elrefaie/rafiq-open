// كل الإعدادات من متغيرات البيئة، عشان نفس الكود يشتغل محلياً وعلى Railway
// وعلى السيرفر الخاص بعدين من غير أي تعديل في الكود.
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
  // على سيرفر وراه Caddy/nginx خليه 127.0.0.1 عشان البورت مايبقاش مكشوف للعالم
  host: process.env.RF_HOST || '0.0.0.0',
  timezone: process.env.TZ,
  ownerName: process.env.RF_OWNER_NAME || 'المالك',
  databaseUrl,
  databaseSsl:
    process.env.RF_PGSSL === 'true' ||
    process.env.RF_PGSSL === '1' ||
    /sslmode=require/.test(databaseUrl) ||
    /neon\.tech|supabase\.co|render\.com|amazonaws\.com/.test(databaseUrl),
  // Railway: RAILWAY_PUBLIC_DOMAIN · Render: RENDER_EXTERNAL_URL · أي هوست تاني: RF_PUBLIC_URL
  publicUrl: (
    process.env.RF_PUBLIC_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
    process.env.RENDER_EXTERNAL_URL ||
    ''
  ).replace(/\/$/, ''),
  adminToken: process.env.RF_ADMIN_TOKEN || '',
  // أسماء صاحب الحساب زي ما بتظهر في تفريغ الاجتماعات (كلها بتشير لنفس الشخص).
  ownerAliases: list(process.env.RF_OWNER_ALIASES).length
    ? list(process.env.RF_OWNER_ALIASES)
    : ['المالك', 'المالك الرفاعي', 'المالك الرفاعى', 'الرفاعي', 'الرفاعى', 'رفاعي', 'رفاعى', 'Owner', 'Owner Elrefaie', 'Elrefaie'],
  // الاجتماعات: موديل Gemini اللي بيفرّغ ويحلل. افتراضيًا نفس عيلة الموديل
  // اللي رفيق شغال بيها، وممكن نغيّره من متغير بيئة من غير أي تعديل في الكود.
  meeting: {
    model: process.env.RF_MEETING_MODEL || process.env.RF_GEMINI_MODEL || 'gemini-3.5-flash-lite',
  },
  telegram: {
    token: process.env.RF_TELEGRAM_BOT_TOKEN || '',
    webhookSecret: process.env.RF_TELEGRAM_WEBHOOK_SECRET || '',
    apiBase: (process.env.RF_TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
    // لو متظبط، بيتسجل مالك من الأول. لو فاضي، أول شات يعمل /start يبقى المالك.
    ownerChatId: (process.env.RF_OWNER_CHAT_ID || '').trim(),
    // أكواد دعوة صالحة (كل كود بيتستخدم مرة واحدة). فاضية = البوت مقفول على المالك.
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
    // مزوّدان مجانيان متوافقان مع OpenAI، بيستخدموا نفس المحوّل
    groq: {
      apiKey: process.env.RF_GROQ_API_KEY || '',
      model: process.env.RF_GROQ_MODEL || 'qwen/qwen3.8-27b',
      // الحصة على جروق لكل موديل، فكل موديل هنا طبقة حصة لوحده.
      models: (process.env.RF_GROQ_MODELS
        || 'qwen/qwen3.8-27b,openai/gpt-oss-120b,openai/gpt-oss-20b,allam-2-7b')
        .split(',').map((m) => m.trim()).filter(Boolean),
      // تفريغ الصوت احتياطي: بيشتغل بس لو Gemini رجّع 429 أو فشل.
      transcribeModel: process.env.RF_GROQ_TRANSCRIBE_MODEL || 'whisper-large-v3',
      baseUrl: (process.env.RF_GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    },
    // Cloudflare Workers AI: متوافق مع OpenAI كمان، بس الـURL فيه account id
    // و10,000 Neuron في اليوم مجانًا على خطة Workers Free.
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
    // GitHub Models: مجاني بتوكن GitHub بصلاحية models:read.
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
    // NVIDIA NIM (build.nvidia.com): مفتاح مجاني من غير كارت، ومتوافق مع OpenAI.
    // Nemotron 3 Ultra 550B-A55B: سياق لحد مليون توكن، بس بنحط حد أصغر عشان
    // الطلب الكبير مايروحش على مزوّد صغير ونضيّع محاولة.
    nvidia: {
      apiKey: process.env.RF_NVIDIA_API_KEY || '',
      model: process.env.RF_NVIDIA_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
      models: (process.env.RF_NVIDIA_MODELS || 'nvidia/nemotron-3-ultra-550b-a55b')
        .split(',').map((m) => m.trim()).filter(Boolean),
      baseUrl: (process.env.RF_NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, ''),
    },
  },
  // صور: Pollinations مجاني ومن غير مفتاح.
  images: {
    baseUrl: (process.env.RF_IMAGES_BASE_URL || 'https://image.pollinations.ai/prompt')
      .replace(/\/$/, ''),
  },
  // بحث ويب: Tavily مجاني 1000 كريديت/شهر (البحث البسيط = كريديت).
  search: {
    tavilyKey: process.env.RF_TAVILY_API_KEY || '',
    baseUrl: (process.env.RF_TAVILY_BASE_URL || 'https://api.tavily.com').replace(/\/$/, ''),
  },
  // قراءة أي لينك: r.jina.ai مجاني ومن غير مفتاح، وبيحوّل الصفحة لنص.
  links: {
    readerBase: (process.env.RF_LINK_READER_BASE || 'https://r.jina.ai').replace(/\/$/, ''),
  },
  // ملخص المحادثة بيتجدد كل عدد رسايل، وبيتحقن في البرومبت.
  summaryEveryMessages: Number(process.env.RF_SUMMARY_EVERY || 30),
  // أخبار اقتصادية: خلاصة RSS + فلتر صارم على البلاستيك والدولار والطاقة.
  news: {
    // المصادر: المصري اليوم (أخبار عامة محدثة) + Enterprise (اقتصادي).
    // youm7 اتشال لأنه بقى بيرد 301 على صفحة HTML بدل RSS (وقف الأخبار ٣ أيام).
    feeds: (process.env.RF_NEWS_FEEDS
      || 'https://www.almasryalyoum.com/rss/rssfeed,https://enterprise.press/feed/')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // مصادر إضافية: Enterprise بقى 301 على enterpriseam.com والخلاصة هناك فاضية
    // (صفر عنصر) من 12-23. البورصة وأموال الغد شغالين واقتصاديين، وبيتضافوا في
    // السكجولر على أي مصادر متظبطة في البيئة (RF_NEWS_FEEDS) مش بدلها.
    extraFeeds: (process.env.RF_NEWS_EXTRA_FEEDS
      || 'https://www.alborsaanews.com/feed,https://www.amwalalghad.com/feed')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // فحص الإرسال: كل ١٠ دقايق عشان أول رسالة بعد ٧:٥٥ تطلع بسرعة.
    checkMinutes: Number(process.env.RF_NEWS_CHECK_MINUTES || 10),
    // قراءة المصادر: كل ساعة، عشان مانضربش المواقع بطلبات كتيرة.
    fetchMinutes: Number(process.env.RF_NEWS_FETCH_MINUTES || 60),
    keywords: (process.env.RF_NEWS_KEYWORDS
      || 'بلاستيك,بوليمر,بتروكيماويات,نافتا,راتنج,خامات,pp,pe,pvc,pet,دولار,الجنيه,سعر الصرف,المركزي,طاقة,كهرباء,بترول,غاز,وقود,سولار')
      .split(',').map((w) => w.trim()).filter(Boolean),
  },
  // الصوت: Gemini TTS بصوت Achird لرسالة الأخبار. لو RF_TTS_MODEL فاضي
  // بنكتشف موديل TTS من قائمة موديلات Gemini وقت التشغيل.
  // الذاكرة الدلالية: موديل embeddings من Gemini (لو فاضي بيتكشف وقت التشغيل)
  // وأبعاد المتجه لازم تطابق عمود vector في الداتابيز.
  embedding: {
    model: process.env.RF_EMBED_MODEL || '',
    dim: Number(process.env.RF_EMBED_DIM || 768),
  },
  tts: {
    model: process.env.RF_TTS_MODEL || '',
    voice: process.env.RF_TTS_VOICE || 'Achird',
  },
  // مراقبة مشاريع مستقل: RSS مجاني، فحص كل 12 دقيقة، وفلتر على شغل المالك.
  jobs: {
    rssUrl: process.env.RF_JOBS_RSS_URL || 'https://mostaql.com/rss',
    checkMinutes: Number(process.env.RF_JOBS_CHECK_MINUTES || 12),
    keywords: (process.env.RF_JOBS_KEYWORDS
      || 'apex,oracle,pl/sql,plsql,erp,zatca,فاتورة إلكترونية,فاتوره الكترونيه,next.js,nextjs,react,رياكت')
      .split(',').map((w) => w.trim()).filter(Boolean),
  },
  // الفيديو: مزوّدان مجانيان. المفاتيح من الخزنة، والروابط قابلة للتغيير
  // عشان الاختبارات تشغّل سيرفر مزيّف بدل الشبكة.
  video: {
    fablunKey: process.env.RF_FABLUN_API_KEY || '',
    fablunBaseUrl: (process.env.RF_FABLUN_BASE_URL || 'https://fablun.com/api/v3').replace(/\/$/, ''),
    siliconflowKey: process.env.RF_SILICONFLOW_API_KEY || '',
    siliconflowBaseUrl: (process.env.RF_SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1').replace(/\/$/, ''),
    json2videoKey: process.env.RF_JSON2VIDEO_API_KEY || '',
    json2videoBaseUrl: (process.env.RF_JSON2VIDEO_BASE_URL || 'https://api.json2video.com/v2').replace(/\/$/, ''),
    // أقصى وقت نستنى فيه الرندر قبل ما نقول للمستخدم إنه لسه شغال
    waitSeconds: num(process.env.RF_VIDEO_WAIT_SECONDS, 180),
    // كل قد إيه بنسأل على الرندر (الافتراضي ٥ ثواني، والاختبارات بتقصّره)
    pollMs: num(process.env.RF_VIDEO_POLL_MS, 5000),
  },
  notesDir: process.env.RF_NOTES_DIR || './data/notes',
  // حصص يومية لكل مستخدم (المالك معفى). صفر = بلا حد.
  limits: {
    messages: num(process.env.RF_LIMIT_MESSAGES, 60),
    searches: num(process.env.RF_LIMIT_SEARCHES, 10),
    images: num(process.env.RF_LIMIT_IMAGES, 10),
    // تعديل صورة موجودة (Cloudflare) بيتحسب لكل المستخدمين بما فيهم المالك،
    // عشان الـ10,000 Neuron اليومية مايستهلكهاش مستخدم واحد.
    imageEdits: num(process.env.RF_LIMIT_IMAGE_EDITS, 20),
    videos: num(process.env.RF_LIMIT_VIDEOS, 2),
  },
  // تعديل الكود من الشات: مقفول افتراضيًا، ولما يتفتح بيرفع على فرع ويفتح PR
  // بس — الدمج بإيد المالك، مفيش auto-merge.
  // اسم مستخدم الويب بتاع المالك (يتظبط على حسابه وقت التشغيل).
  ownerUsername: process.env.RF_OWNER_USERNAME || 'owner_test',
  // صحة المزوّدين: مدة إخراج المزوّد الواقع، وأقصى وقت لمحاولة واحدة.
  llmHealth: {
    cooldownMinutes: num(process.env.RF_LLM_COOLDOWN_MINUTES, 15),
    attemptTimeoutMs: num(process.env.RF_LLM_ATTEMPT_TIMEOUT_MS, 25_000),
  },
  selfEdit: {
    enabled: String(process.env.RF_SELF_EDIT || '').toLowerCase() === 'on',
    // قاعدة بيانات منفصلة للتستات. لو فاضية، بوابة التست بتقفل ومفيش دمج.
    gateDatabaseUrl: process.env.RF_GATE_DATABASE_URL || '',
    // 'local' = التستات جوه الخدمة، 'actions' = على GitHub Actions. الخطة
    // المجانية على Render مش بتستحمل تشغيل التستات جوه نفس الكونتينر.
    gateMode: (process.env.RF_GATE_MODE || 'local').toLowerCase(),
    // أقصى انتظار لنتيجة التستات على جيت هاب قبل ما نقفل التعديل.
    gateWaitMinutes: num(process.env.RF_GATE_WAIT_MINUTES, 20),
  },
  // حلقة التطوير المستمرة: تحسين واحد كل فترة، بوابة تستات، دمج، ورجوع تلقائي.
  improve: {
    enabled: String(process.env.RF_IMPROVE || 'on').toLowerCase() === 'on',
    intervalHours: num(process.env.RF_IMPROVE_INTERVAL_HOURS, 6),
    // بعد محاولة فاشلة (تستات أو موديل) بنحاول تاني بعد المدة دي بدل ٦ ساعات.
    retryMinutes: num(process.env.RF_IMPROVE_RETRY_MINUTES, 10),
    // مدة المراقبة بعد النشر قبل الحكم على التحسين.
    observeMinutes: num(process.env.RF_IMPROVE_OBSERVE_MINUTES, 15),
    digestAt: process.env.RF_IMPROVE_DIGEST_AT || '21:00',
  },
  // الدخول بجوجل: مقفول لحد ما الـclient يتحط. الإيميلات المسموحة صريحة.
  google: {
    clientId: process.env.RF_GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.RF_GOOGLE_CLIENT_SECRET || '',
    ownerEmail: process.env.RF_OWNER_EMAIL || '',
    allowedEmails: (process.env.RF_GOOGLE_ALLOWED_EMAILS || process.env.RF_OWNER_EMAIL || '')
      .split(',').map((v) => v.trim()).filter(Boolean),
    tokenUrl: process.env.RF_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    tokenInfoUrl: process.env.RF_GOOGLE_TOKENINFO_URL || 'https://oauth2.googleapis.com/tokeninfo',
  },
  // وقت النسخة الاحتياطية اليومية (بتوقيت القاهرة). فاضي = متعطلة.
  backupAt: process.env.RF_BACKUP_AT || '03:30',
  historyLimit: num(process.env.RF_HISTORY_LIMIT, 60),
  maxToolSteps: num(process.env.RF_MAX_TOOL_STEPS, 12),
  // أقصى طول للرد الواحد. ١٥٠٠ كان قليل جداً لأي كود حقيقي.
  maxOutputTokens: num(process.env.RF_MAX_OUTPUT_TOKENS, 8192),
  // جيت هاب: مستودع واحد بس، والتوكن fine-grained بصلاحية contents + pull requests.
  github: {
    token: process.env.RF_GITHUB_TOKEN || '',
    repo: process.env.RF_GITHUB_REPO || '',
    baseBranch: process.env.RF_GITHUB_BASE_BRANCH || 'main',
    apiUrl: (process.env.RF_GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
  },
  // تشغيل كود معزول (Judge0 CE، مجاني من غير مفتاح)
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
  // الراوتينج بيسقط على أي مزوّد متظبط، فمفتاح واحد كفاية.
  const anyModelKey = [
    config.llm.gemini.apiKey,
    config.llm.openai.apiKey,
    config.llm.groq.apiKey,
    config.llm.openrouter.apiKey,
  ].some(Boolean);
  if (!anyModelKey) missing.push('مفتاح موديل واحد على الأقل (RF_GEMINI_API_KEY أو غيره)');
  return missing;
}

export function activeModel() {
  return config.llm.provider === 'openai'
    ? `${config.llm.provider}/${config.llm.openai.model}`
    : `${config.llm.provider}/${config.llm.gemini.model}`;
}