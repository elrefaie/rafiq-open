// الراوتينج: كل طلب بيروح للموديل الأنسب، ولو وقع بنحوّل للتالي فوراً.
// كل المزوّدين هنا مجانيين وبحدود، فالفكرة إننا نوزّع الحمل ونستفيد من كل واحد
// في اللي هو أحسن فيه بدل ما نعلّق على مزوّد واحد.
import { config } from '../config.js';
import { query } from '../db.js';
import { logger } from '../logger.js';
import { markFail, markOk, usableChain } from './health.js';
import * as gemini from './gemini.js';
import { createClient } from './openai.js';

const clients = {
  gemini: {
    name: 'gemini',
    ready: () => Boolean(config.llm.gemini.apiKey),
    complete: gemini.complete,
    transcribe: gemini.transcribe,
  },
  openai: createClient({ name: 'openai', ...config.llm.openai }),
  groq: createClient({ name: 'groq', ...config.llm.groq }),
  cloudflare: createClient({ name: 'cloudflare', ...config.llm.cloudflare }),
  githubModels: createClient({ name: 'github-models', ...config.llm.githubModels }),
  openrouter: createClient({ name: 'openrouter', ...config.llm.openrouter }),
  nvidia: createClient({ name: 'nvidia', ...config.llm.nvidia }),
};

// ترتيب التفضيل لكل نوع طلب. الأول هو المفضل، والباقي بدائل لو رجع 429 أو خطأ.
const CHAINS = {
  // الوسائط (صورة/PDF/صوت) محتاجة مزوّد شايفها
  vision: ['gemini', 'openrouter', 'groq', 'cloudflare', 'openai', 'githubModels'],
  // الكود: جروق أسرع وأقوى في الكود في المجاني
  code: ['groq', 'nvidia', 'cloudflare', 'gemini', 'openrouter', 'openai', 'githubModels'],
  // النص الطويل: جيميناي عنده أكبر سياق
  long: ['gemini', 'nvidia', 'groq', 'cloudflare', 'openrouter', 'openai', 'githubModels'],
  // محادثة عادية: الأخف والأسرع
  chat: ['gemini', 'nvidia', 'groq', 'cloudflare', 'openrouter', 'openai', 'githubModels'],
};

// حدود السياق التقريبية لكل مزوّد (بالتوكن). الأرقام دي مش دقيقة ومش لازم
// تكون: الهدف إننا مانبعتش طلب كبير لمزوّد صغير وناخد 413 ونضيّع محاولة كاملة
// ونكتب فشل في اللوج كل مرة.
const CONTEXT_LIMITS = {
  gemini: 200000,
  nvidia: 100000,
  openrouter: 60000,
  openai: 60000,
  githubModels: 30000,
  cloudflare: 20000,
  groq: 12000,
};

const DEFAULT_LIMIT = 12000;

export function contextLimitFor(name) {
  return CONTEXT_LIMITS[name] || DEFAULT_LIMIT;
}

// تقدير حجم الطلب بالتوكن من غير tokenizer: العربي والإنجليزي والكود فيهم
// متوسط أقل من ٤ حروف للتوكن، فبنقسم على ٣ عشان التقدير يبقى متحفظ.
export function estimateTokens({ system = '', messages = [], tools = [] } = {}) {
  let chars = String(system || '').length;
  for (const message of messages) {
    chars += String(message?.content ?? '').length;
    if (message?.tool_calls) chars += JSON.stringify(message.tool_calls).length;
  }
  if (tools?.length) chars += JSON.stringify(tools).length;
  return Math.ceil(chars / 3);
}

const CODE_HINTS =
  /(كود|برمج|باج|بَجّ|خطأ|ايرور|إيرور|error|bug|debug|function|دالة|سكربت|script|python|javascript|typescript|node|sql|regex|compile|stack ?trace)/i;

export function classify({ text = '', media = null }) {
  if (media?.parts?.length) return 'vision';
  const value = String(text || '');
  if (CODE_HINTS.test(value)) return 'code';
  if (value.length > 1200) return 'long';
  return 'chat';
}

export function chainFor(taskClass) {
  return (CHAINS[taskClass] || CHAINS.chat).filter((name) => clients[name]?.ready?.());
}

export function activeProviders() {
  return Object.keys(clients).filter((name) => clients[name]?.ready?.());
}

export function provider() {
  const chain = chainFor('chat');
  if (!chain.length) throw new Error('مفيش مزوّد موديل متظبط.');
  return clients[chain[0]];
}

// السقوط للتالي بيحصل على الأعطال المؤقتة (429، 5xx، الشبكة) وعلى 413 كمان:
// مزوّد رفض الطلب لحجمه، ومزوّد تاني بنافذة أكبر يقدر يرد عليه.
// خطأ 400 معناه الطلب نفسه غلط، فمفيش فايدة من إعادة إرساله لمزوّد تاني.
export function isRetryable(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 408 || status === 413 || status === 429 || status >= 500;
}

// هل الفشل ده معناه إن المزوّد نفسه واقع (فنشيله من الدورة شوية)؟
// 413 مش عيب المزوّد، فمش بنحطه في قايمة الواقعين.
export function marksProviderDown(err) {
  const message = String(err?.message || '');
  const status = Number((message.match(/\b(\d{3})\b/) || [])[1]);
  if (!status) return true;
  return status === 408 || status === 429 || status >= 500;
}

// وقت المحاولة الواحدة. المزوّد البطيء مايعطّلش الرد: بنقفل عليه ونروح للي بعده.
function attemptTimeout(taskClass) {
  if (taskClass === 'vision') return Math.round(config.llmHealth.attemptTimeoutMs * 2);
  if (taskClass === 'long') return Math.round(config.llmHealth.attemptTimeoutMs * 1.6);
  return config.llmHealth.attemptTimeoutMs;
}

function withTimeout(promise, ms, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} timeout after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

// سجل التبديل: بيتكتب في الداتابيز عشان يظهر في /web/admin، ومش بيعطّل الرد.
function recordEvent(provider, kind, error) {
  query('INSERT INTO provider_events (provider, kind, error) VALUES ($1, $2, $3)', [
    provider,
    kind,
    error ? String(error).slice(0, 300) : null,
  ]).catch(() => {});
}

const ALL_DOWN_REPLY =
  'معلش، كل مزوّدين الموديل مشغولين دلوقتي (حصص أو أعطال مؤقتة). جرب تاني بعد شوية، ولو عندك حاجة مستعجلة قولها في سطر وأنا أحاول تاني.';

export async function complete({ system, messages, tools = [], media = null }) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const taskClass = classify({ text: lastUser?.content || '', media });
  const full = chainFor(taskClass);
  if (!full.length) throw new Error('مفيش مزوّد موديل متظبط (مفيش مفتاح).');

  // اللي واقع بيتشال من الدورة، وبيرجع لوحده بعد المدة.
  const { chain: usable, down, allDown } = usableChain(full);
  if (down.length) {
    logger.info('model providers skipped', { source: 'llm.router', task_class: taskClass, skipped: down });
  }

  // ترشيح بالحجم قبل الإرسال: مزوّد نافذته أصغر من الطلب بيتشال من الطريق
  // بدل ما نبعت ونستنى 413 ونضيّع محاولة ونكتب فشل كل مرة.
  const estimate = estimateTokens({ system, messages, tools });
  let chain = usable.filter((name) => estimate <= contextLimitFor(name));
  const tooSmall = usable.filter((name) => estimate > contextLimitFor(name));
  if (tooSmall.length) {
    recordEvent(tooSmall[0], 'skip', `prompt ~${estimate} tokens > ${contextLimitFor(tooSmall[0])}`);
    logger.info('model providers skipped for size', {
      source: 'llm.router',
      task_class: taskClass,
      estimate,
      skipped: tooSmall,
    });
  }
  if (!chain.length) {
    // كل المزوّدين المتاحين نافذتهم أصغر من الطلب: بنجرب الأوسع بدل ما نرد بفشل.
    const widest = usable
      .slice()
      .sort((a, b) => contextLimitFor(b) - contextLimitFor(a))[0];
    if (widest) {
      chain = [widest];
      recordEvent(widest, 'switch', `widest context for ~${estimate} tokens`);
      logger.warn('all providers too small, trying widest', {
        source: 'llm.router',
        provider: widest,
        estimate,
        limit: contextLimitFor(widest),
      });
    }
  }

  let lastError = null;
  let tried = 0;
  for (const name of chain) {
    tried += 1;
    try {
      const result = await withTimeout(
        clients[name].complete({ system, messages, tools, media }),
        attemptTimeout(taskClass),
        name,
      );
      markOk(name);
      if (lastError) {
        // اتنقلنا من مزوّد لمزوّد تاني: بنسجله عشان يبان في لوحة الإدارة.
        recordEvent(name, 'switch', `${lastError.provider || '?'} -> ${name}`);
        logger.warn('model provider switched', { source: 'llm.router', to: name, task_class: taskClass });
      }
      return { ...result, provider: name, taskClass, switched: Boolean(lastError) };
    } catch (err) {
      lastError = err;
      err.provider = name;
      const retryable = isRetryable(err);
      if (marksProviderDown(err)) markFail(name, err);
      recordEvent(name, 'fail', `${err.message || err}`);
      logger.warn('model provider failed', {
        source: 'llm.router',
        provider: name,
        task_class: taskClass,
        will_retry_elsewhere: retryable,
        error: String(err).slice(0, 200),
      });
      // 400 معناه الطلب نفسه غلط، فمفيش فايدة من مزوّد تاني.
      if (!retryable) throw err;
    }
  }

  // كل المزوّدين وقعوا: رد واضح بدل ما الطلب يعلّق أو المستخدم يشوف خطأ.
  recordEvent('all', 'down', `tried ${tried} providers`);
  logger.error('all model providers failed', lastError, { source: 'llm.router', task_class: taskClass, all_down: Boolean(allDown) });
  return { text: ALL_DOWN_REPLY, toolCalls: [], provider: 'fallback', taskClass, fallback: true };
}

// تفريغ الصوت: Gemini الأساسي لأنه بيفهم العامية المصرية أحسن،
// وGroq Whisper احتياطي لو جيميناي رجّع 429 أو فشل.
export async function transcribe(args) {
  const chain = ['gemini', 'groq'].filter((name) => clients[name]?.ready?.());
  if (!chain.length) throw new Error('تحويل الصوت محتاج مفتاح Gemini أو Groq.');
  let lastError = null;
  for (const name of chain) {
    try {
      const text = await clients[name].transcribe(args);
      if (name !== 'gemini') logger.warn('transcribe fell back', { provider: name });
      return text;
    } catch (err) {
      lastError = err;
      logger.warn('transcribe provider failed', { provider: name, error: String(err).slice(0, 200) });
    }
  }
  throw lastError || new Error('مفيش مزوّد قدر يفرّغ الصوت.');
}
