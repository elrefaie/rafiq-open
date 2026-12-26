// حلقة التطوير المستمرة: رفيق بيختار تحسين واحد صغير، بيعمله على فرع rafiq/،
// بيشغّل بوابة التستات، وبيدمجه بس لو التستات نجحت، وبعدها بيكمّل للي بعده.
// قبل الدمج بيسجّل خط أساس (أخطاء ٢٤ ساعة + نسبة الرسائل اللي ملهاش رد)، وبعد
// النشر بيقارن؛ لو الحالة اتدهورت بيرجّع التحسين تلقائيًا ويكمّل.
//
// الأفكار مش قايمة ثابتة بتتلف: فيه backlog بيكبر من دليل حقيقي في الداتا
// (فشل أدوات، أسئلة متكررة)، وكل فكرة معاها دليلها ودرجة أثرها، والحلقة
// بتاخد الأعلى أثر. لو مفيش دليل جديد بترجع فاضية بدل ما تعيد القديم.
//
// التغيير واحد في المرة، والملفات الخطرة (أمان/جلسات/إعدادات/فلوس/الحزم)
// ممنوعة في selfedit.js نفسه، مش هنا. الموديل بيكتب "بقعة" صغيرة (find/replace)
// والكود بيتحقق إنها موجودة مرة واحدة قبل ما يعمل أي فرع.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';
import { readFile } from './github.js';
import { collectSources } from './idea-sources.js';
import { checkPath, mergeEdit, proposeChange } from './selfedit.js';
import { dayKey, partsInTz } from './time.js';
import { healthAfterDeploy } from './selfedit.js';

// أفكار البداية: كل واحدة تحسين صغير ومحدد في ملف مسموح. بتتحط في الـbacklog
// مرة واحدة كأفكار منخفضة الأثر، وبعد ما تتعمل بتتقفل ومش بترجع تاني.
export const IDEAS = [
  {
    key: 'chat-placeholder',
    title: 'نص خانة الكتابة في المحادثة يقول إيه اللي ينفع تكتبه',
    path: 'src/web/i18n.js',
    instruction:
      'حسّن قيمة chat_placeholder في العربي والإنجليزي: لازم تقول للمستخدم إنه يقدر يكتب أي حاجة (تذكير، ملاحظة، سؤال، مصروف) في سطر قصير. متغيّرش أي مفتاح تاني.',
  },
  {
    key: 'chat-empty',
    title: 'الحالة الفاضية في المحادثة تشرح إيه اللي رفيق بيعمله',
    path: 'src/web/i18n.js',
    instruction:
      'حسّن chat_empty في العربي والإنجليزي: جملة واحدة قصيرة تقول إنه يبدأ بأي طلب، مع مثال واحد (تذكير بكرة الصبح، أو مصروف النهاردة). متغيّرش أي مفتاح تاني.',
  },
  {
    key: 'notes-empty',
    title: 'الحالة الفاضية في الملاحظات تدّي مثال',
    path: 'src/web/i18n.js',
    instruction:
      'حسّن notes_empty في العربي والإنجليزي: جملة قصيرة فيها مثال لملاحظة مفيدة (زي خامات المصنع أو فكرة مشروع). متغيّرش أي مفتاح تاني.',
  },
  {
    key: 'reminders-empty',
    title: 'الحالة الفاضية في التذكيرات تدّي مثال واضح',
    path: 'src/web/i18n.js',
    instruction:
      'حسّن reminders_empty في العربي والإنجليزي: جملة قصيرة فيها مثال تذكير بوقت (زي «فكرني بكرة ٨ الصبح بمكالمة المصنع»). متغيّرش أي مفتاح تاني.',
  },
  {
    key: 'thread-gap',
    title: 'مسافة أوسع بين فقاعات المحادثة على الموبايل',
    path: 'src/web/static/rafiq.css',
    instruction:
      'زوّد المسافة بين فقاعات المحادثة شوية على الموبايل بس (جوه @media (max-width: 40rem)) عشان القراية تبقى أريح: ضيف قاعدة .thread { gap: var(--s-4); } في بلوك الموبايل. متغيّرش أي حاجة تانية.',
  },
  {
    key: 'focus-ring',
    title: 'حدّ واضح للعنصر اللي عليه التركيز في الفورم',
    path: 'src/web/static/rafiq.css',
    instruction:
      'حسّن حدّ التركيز على الأزرار: ضيف قاعدة button:focus-visible بحدّ ظاهر بلون الهوية (outline: 3px solid var(--brand-400); outline-offset: 2px) عشان اللي بيستخدم الكيبورد يشوف مكانه. متغيّرش أي حاجة تانية.',
  },
];

// اسم الأداة → الملف اللي بيعيش فيه كودها. الفكرة من فشل أداة لازم تروح
// للملف الصح، ولو الأداة مش معروفة هنا بنسيبها (مش بنخمّن مسار).
const TOOL_FILES = {
  edit_photo: 'src/tools/image-edit.js',
  make_image: 'src/tools/images.js',
  web_search: 'src/tools/search.js',
  read_link: 'src/tools/links.js',
  notes: 'src/tools/notes.js',
  set_reminder: 'src/tools/reminders.js',
  expenses: 'src/tools/expenses.js',
  daily_summary: 'src/tools/summary.js',
  my_changes: 'src/tools/changes.js',
};

const CURSOR_KEY = 'improve_cursor';
const BACKLOG_KEY = 'improve_backlog';

async function setting(key) {
  const { rows } = await query('SELECT value FROM settings WHERE key = $1', [key]);
  return rows[0]?.value ?? null;
}

async function setSetting(key, value) {
  await query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
    [key, String(value)],
  );
}

// الأفكار بتتلف بالترتيب. لو خلصت بترجع للأول، والفشل بيتسجل في self_edits.
export async function nextIdea() {
  const raw = Number(await setting(CURSOR_KEY));
  const index = Number.isFinite(raw) && raw >= 0 ? raw % IDEAS.length : 0;
  return { index, idea: IDEAS[index] };
}

async function advanceCursor(index) {
  await setSetting(CURSOR_KEY, (index + 1) % IDEAS.length);
}

// ---------- الـbacklog: أفكار بدليل ----------

export async function readBacklog() {
  const raw = await setting(BACKLOG_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function writeBacklog(list) {
  const trimmed = (Array.isArray(list) ? list : []).slice(-80);
  await setSetting(BACKLOG_KEY, JSON.stringify(trimmed));
  return trimmed;
}

function seedBacklog() {
  return IDEAS.map((idea) => ({
    key: idea.key,
    title: idea.title,
    path: idea.path,
    instruction: idea.instruction,
    evidence: 'فكرة بداية (مش من الداتا)',
    score: 1,
    status: 'pending',
    created_at: new Date().toISOString(),
  }));
}

// مسار الملف المسؤول من الـstack: بناخد أول إطار مش بنية تحتية، لأن db.js
// هو اللي بيرمي والملف اللي فوقه هو اللي فيه الغلطة الحقيقية.
const STACK_SKIP = new Set(['src/db.js', 'src/logger.js', 'src/index.js']);

export function errorPathFromStack(stack) {
  const text = String(stack || '');
  const found = [...text.matchAll(/\/(?:[\w.-]+\/)*src\/([\w.\/-]+?\.js)/g)].map((m) => `src/${m[1]}`);
  return found.find((path) => !STACK_SKIP.has(path)) || null;
}

// استخراج أفكار من الدليل اللي في الداتابيز. كل فكرة بتيجي بعدد المرات
// ورسالة مثال، عشان اللي بيقرا يعرف هي ليه موجودة.
export async function mineEvidence(now = new Date()) {
  const ideas = [];

  // ١) أدوات فشلت: الخطأ نفسه متسجل في رسالة الأداة.
  try {
    const { rows } = await query(
      `SELECT tool_name, count(*)::int AS fails, max(left(content, 200)) AS sample
         FROM messages
        WHERE role = 'tool' AND content LIKE '{"ok":false%'
          AND created_at > now() - interval '14 days'
        GROUP BY 1
        ORDER BY fails DESC
        LIMIT 5`,
    );
    for (const row of rows) {
      const path = TOOL_FILES[row.tool_name];
      if (!path) continue;
      if (Number(row.fails) < 2) continue; // مرة واحدة ممكن تكون صدفة
      const sample = String(row.sample || '').slice(0, 160);
      ideas.push({
        key: `tool-fail:${row.tool_name}`,
        title: `أداة ${row.tool_name} فشلت ${row.fails} مرة`,
        path,
        instruction: `أداة ${row.tool_name} في الملف ${path} فشلت ${row.fails} مرة في آخر ١٤ يوم. حسّن تعاملها مع الفشل: رسالة أوضح للمستخدم تشرح السبب الحقيقي وتقول يعمل إيه، بدل رسالة عامة. ده مثال الخطأ اللي وصل فعلًا: ${sample}. غيّر رسالة/مسار الفشل بس، ومتغيّرش منطق النجاح.`,
        evidence: `فشلت ${row.fails} مرة في آخر ١٤ يوم. مثال: ${sample}`,
        score: 10 * Number(row.fails),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: tool evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // ٢) أسئلة اتكررت: نفس السؤال بصيغة قريبة أكتر من مرتين.
  try {
    const { rows } = await query(
      `SELECT left(lower(content), 60) AS q, count(*)::int AS times
         FROM messages
        WHERE role = 'user' AND length(content) > 8
          AND content NOT LIKE '[[media%'
          AND created_at > now() - interval '14 days'
        GROUP BY 1
        HAVING count(*) >= 3
        ORDER BY times DESC
        LIMIT 3`,
    );
    for (const row of rows) {
      ideas.push({
        key: `repeat:${String(row.q).slice(0, 40)}`,
        title: `المستخدم سأل نفس السؤال ${row.times} مرة`,
        path: 'src/web/i18n.js',
        instruction: `المستخدم كرر سؤال قريب من ده ${row.times} مرة في آخر أسبوعين: «${String(row.q).slice(0, 60)}». حسّن نص مساعدة أو حالة فاضية في قاموس الترجمة يوضّح الإجابة أو يوجّهه للطريقة الصح، عشان ما يحتاجش يسأل تاني. غيّر نص واحد بس في العربي والإنجليزي.`,
        evidence: `تكرر ${row.times} مرات: «${String(row.q).slice(0, 60)}»`,
        score: 5 * Number(row.times),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: repeat evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // ٣) أخطاء متكررة في اللوج: أقوى دليل عندنا. الخطأ اللي اتكرر فعلًا في
  // الإنتاج بياخد أعلى درجة، ومساره بيتقرا من الـstack نفسه.
  try {
    const { rows } = await query(
      `SELECT message, source, count(*)::int AS times, max(stack) AS stack, max(created_at) AS last_at
         FROM error_log
        WHERE created_at > now() - interval '7 days'
          AND length(message) >= 8
        GROUP BY message, source
        HAVING count(*) >= 3
        ORDER BY times DESC
        LIMIT 3`,
    );
    for (const row of rows) {
      const path = errorPathFromStack(row.stack);
      if (!path) continue;
      // مسار برّه الملفات المسموحة = فكرة مش قابلة للتنفيذ، مش بنضيفها.
      if (!checkPath(path).ok) continue;
      const message = String(row.message || '').slice(0, 160);
      ideas.push({
        key: `error:${message.slice(0, 40)}`,
        title: `خطأ متكرر: ${message.slice(0, 60)} (${row.times} مرة)`,
        path,
        instruction: `الخطأ ده اتكرر ${row.times} مرة في آخر ٧ أيام في الإنتاج: «${message}». صلّح السبب الحقيقي في ${path} بحيث الخطأ ما يتكررش، ولو المشكلة في ترتيب تنفيذ أو استعلام ناقص صلّحه في نفس الملف. متغيّرش أي حاجة برّه الملف ده، ومتلمسش الأمان ولا الإعدادات.`,
        evidence: `${row.times} مرة في آخر ٧ أيام، آخرها ${row.last_at}. المصدر: ${row.source || 'غير معروف'}`,
        score: 15 * Number(row.times),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: error evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // ٤) مصادر خارجية: يوتيوب وأخبار تقنية، بحد ٣ أفكار في اليوم.
  try {
    const external = await mineSourceIdeas(now);
    for (const idea of external) ideas.push(idea);
  } catch (err) {
    logger.warn('improve: external ideas failed', { source: 'improve.sources', error: String(err?.message || err).slice(0, 120) });
  }

  return ideas;
}

// ---------- أفكار من مصادر خارجية (يوتيوب/أخبار) ----------

const SOURCE_DAY_KEY = 'idea_source_day';
const SOURCE_STATS_KEY = 'idea_source_stats';
export const IDEAS_PER_DAY = 3;
const MODEL_CANDIDATES = 10;

function parseIdeaJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('الموديل مارجّعش JSON.');
  return JSON.parse(raw.slice(start, end + 1));
}

// مادة واحدة → فكرة واحدة. لو المادة مش بتخص المالك/رفيق بترجع null، ومفيش فكرة
// من غير لينك مصدر وتاريخ — ده شرط مش اختياري.
async function ideaFromItem(item, now) {
  const answer = await llm.complete({
    system: `انت بتحوّل مادة (فيديو أو خبر) لفكرة واحدة تهم المالك: صاحب مشاريع صغيرة، شغله Oracle APEX وERP والفاتورة الإلكترونية، ومشاريع Next.js/Node، وبيبني "رفيق" بوت تيليجرام لنفسه. مش لازم المادة تكون في مجاله بالظبط — ممكن تكون فكرة مشروع، أداة AI جديدة، حاجة عملية على ويندوز/الموبايل، محتوى/كريتور، أو إنتاجية.
قواعد صارمة:
- لازم تكتب سبب محدد ليه دي تهم المالك (مش «مفيدة للمطورين» ولا كلام عام). سبب عام = {"relevant": false}.
- قيّم: هل ليها تطبيق عملي في أسبوع؟ وهل بتجيب أو توفر فلوس؟
- ممنوع تخترع فكرة مش موجودة في المادة.
رجّع JSON بس بالشكل ده:
{"relevant": true, "why": "سبب محدد في سطر", "practical_week": true, "money": false, "title": "عنوان قصير بالعربي", "instruction": "الفكرة في جملتين، محددة وقابلة للتنفيذ", "path": "مسار ملف في رفيق لو التحسين في الكود، أو فاضي", "kind": "code" أو "proposal"}`,
    messages: [
      {
        role: 'user',
        content: `المصدر: ${item.source_name}\nالتاريخ: ${item.published_at}\nالعنوان: ${item.title}\nالملخص: ${item.summary}\nالرابط: ${item.link}`,
      },
    ],
  });
  const data = parseIdeaJson(answer?.text);
  if (!data || data.relevant !== true) return null;
  const why = String(data.why || '').trim().slice(0, 200);
  // السبب العام مرفوض: لازم يقول تخص المالك ليه بالتحديد.
  if (why.length < 12) return null;
  if (/مفيد(ة)? للمطورين|مهم(ة)? للمطورين|interesting|useful for developers/i.test(why)) return null;
  const title = String(data.title || '').trim().slice(0, 140);
  const instruction = String(data.instruction || '').trim().slice(0, 600);
  if (!title || !instruction) return null;
  let kind = data.kind === 'proposal' ? 'proposal' : 'code';
  let filePath = String(data.path || '').trim();
  // لو المسار مش من الملفات المسموحة، الفكرة تبقى اقتراح لالمالك مش تنفيذ تلقائي.
  if (kind === 'code') {
    const check = filePath ? checkPath(filePath) : { ok: false, error: 'مفيش مسار' };
    if (!check.ok) {
      kind = 'proposal';
      filePath = '';
    }
  } else {
    filePath = '';
  }
  return {
    key: `src:${String(item.link).slice(-40)}`,
    title,
    path: filePath,
    instruction,
    evidence: `${item.source_name} — ${item.published_at} — ${item.link}`,
    source_url: item.link,
    source_name: item.source_name,
    published_at: item.published_at,
    captured_at: item.captured_at || now.toISOString(),
    why_relevant: why,
    practical_week: data.practical_week === true,
    money: data.money === true,
    kind,
    score:
      (kind === 'code' ? 15 : 5) +
      (data.practical_week === true ? 5 : 0) +
      (data.money === true ? 5 : 0),
    status: kind === 'code' ? 'pending' : 'proposal',
    created_at: now.toISOString(),
  };
}

// مرحلة يومية: بتجمع المادة، تفلترها بالكلمات، تسأل الموديل عن أول ١٠ بس،
// وتدخل ٣ أفكار بالكتير في اليوم. الباقي بيتخزن في الإحصاء من غير ما يتحوّل شغل.
export async function mineSourceIdeas(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const [dayKey, countRaw] = String((await setting(SOURCE_DAY_KEY)) || '').split('|');
  let added = dayKey === day ? Number(countRaw) || 0 : 0;
  const list = await readBacklog();
  const seen = new Set(list.map((item) => item.source_url).filter(Boolean));
  const collected = await collectSources({ now });
  const fresh = collected.items.filter((item) => !seen.has(item.link)).slice(0, MODEL_CANDIDATES);
  const out = [];
  for (const item of fresh) {
    if (added >= IDEAS_PER_DAY) break;
    try {
      const idea = await ideaFromItem(item, now);
      if (!idea) continue;
      out.push(idea);
      seen.add(item.link);
      added += 1;
    } catch (err) {
      logger.warn('improve: idea from source failed', { source: 'improve.sources', link: item.link, error: String(err?.message || err).slice(0, 120) });
    }
  }
  await setSetting(SOURCE_DAY_KEY, `${day}|${added}`);
  await setSetting(
    SOURCE_STATS_KEY,
    JSON.stringify({
      day,
      scanned: collected.scanned,
      matched: collected.matched,
      candidates: fresh.length,
      added,
      errors: collected.errors,
    }),
  );
  return out;
}

// اختيار الفكرة: الأعلى أثر من الـbacklog. بنستخرج الدليل في كل مرة (مش بس
// لما الـbacklog يفضى) لأن فكرة من الداتا أعلى أثر من فكرة البداية، ولازم
// تسبقها. لو مفيش دليل جديد ولا فكرة مستنية، بنرجّع فاضي — الحلقة تسكت
// بدل ما تعيد القديم.
// المسارات اللي اتعمل عليها تعديل ناجح في آخر أسبوع. الحلقة كانت بتلف على نفس
// نصوص الواجهة (٤ تعديلات في يوم واحد) لأن أفكار البداية كلها في ملف واحد.
export async function recentEditPaths(days = 7) {
  const { rows } = await query(
    `SELECT DISTINCT jsonb_array_elements(files)->>'path' AS path
       FROM self_edits
      WHERE status IN ('verified', 'deployed', 'merged_waiting')
        AND files IS NOT NULL
        AND created_at > now() - ($1 || ' days')::interval`,
    [String(Number(days) || 7)],
  );
  return new Set(rows.map((row) => row.path).filter(Boolean));
}

export async function pickIdea(now = new Date()) {
  let list = await readBacklog();
  if (!list.length) {
    list = seedBacklog();
    await writeBacklog(list);
  }
  const fresh = await mineEvidence(now);
  const known = new Set(list.map((item) => item.key));
  const added = fresh.filter((item) => !known.has(item.key));
  const mined = added.length;
  if (added.length) {
    list = list.concat(added);
    await writeBacklog(list);
  }
  // فكرة فشلت (الموديل أو نص مش موجود): بتاخد محاولة تانية واحدة بعد مهلة،
  // بدل ما تتقفل للأبد والـbacklog يفضى والحلقة تسكت خلاص.
  let revived = 0;
  for (const item of list) {
    if (item.status !== 'failed' || item.revived) continue;
    const closedAt = item.closed_at ? new Date(item.closed_at).getTime() : 0;
    if (!closedAt || now.getTime() - closedAt < config.improve.retryMinutes * 60 * 1000) continue;
    item.status = 'pending';
    item.revived = true;
    revived += 1;
  }
  if (revived) await writeBacklog(list);
  const pending = list.filter((item) => item.status === 'pending');
  if (!pending.length) return { idea: null, mined };

  // مسار اشتغل عليه تعديل ناجح في آخر أسبوع مايتكررش: الأفضل إن الحلقة تستنى
  // دليل جديد (خطأ متكرر أو سؤال متكرر) بدل ما تعدّل نفس ملف النصوص تاني.
  let touched = new Set();
  try {
    touched = await recentEditPaths();
  } catch (err) {
    logger.warn('improve: recent paths failed', { source: 'improve', error: String(err.message || err).slice(0, 120) });
  }
  const allowed = pending.filter((item) => !(item.path && touched.has(item.path)));
  if (!allowed.length) {
    logger.info('improve: every pending idea is on a recently edited path', {
      source: 'improve', pending: pending.length, touched: touched.size,
    });
    return { idea: null, mined, cooled: pending.length };
  }
  allowed.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  return { idea: allowed[0], mined, cooled: pending.length - allowed.length };
}

export async function markIdea(key, status, note = '') {
  if (!key) return;
  const list = await readBacklog();
  const item = list.find((row) => row.key === key);
  if (!item) return;
  item.status = status;
  item.note = String(note || '').slice(0, 200);
  item.closed_at = new Date().toISOString();
  await writeBacklog(list);
}

// بقعة نصية: لازم النص القديم موجود مرة واحدة بالظبط، والتعديل صغير.
export function applyPatch(content, patch) {
  const find = String(patch?.find ?? '');
  const replace = String(patch?.replace ?? '');
  if (!find.trim()) return { ok: false, error: 'النص القديم فاضي.' };
  if (find === replace) return { ok: false, error: 'مفيش تغيير حقيقي.' };
  const first = content.indexOf(find);
  if (first < 0) return { ok: false, error: 'النص القديم مش موجود في الملف.' };
  if (content.indexOf(find, first + 1) >= 0) return { ok: false, error: 'النص القديم متكرر أكتر من مرة.' };
  return { ok: true, content: content.slice(0, first) + replace + content.slice(first + find.length) };
}

const PATCH_SYSTEM = `انت بتطوّر واجهة ويب صغيرة اسمها "رفيق". هتاخد ملف كامل وتحسين واحد مطلوب.
رجّع JSON بس، من غير أي شرح أو علامات كود، بالشكل ده بالظبط:
{"summary": "سطر واحد بالعربي يوصف التحسين", "find": "نص موجود حرفيًا في الملف", "replace": "النص الجديد"}
قواعد صارمة:
- "find" لازم يكون مقطوع حرفيًا من الملف اللي هتاخده، وقصير (سطر أو اتنين)، ومش متكرر.
- "replace" لازم يكون نفس الشكل (نفس الأقواس والفواصل والاقتباسات) عشان الملف يفضل صالح.
- غيّر حاجة واحدة بس. متلمسش أي جزء تاني.
- العربي مصري بسيط، والإنجليزي مكتوب طبيعي.`;

function parsePatch(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('الموديل مارجّعش JSON.');
  const data = JSON.parse(raw.slice(start, end + 1));
  return {
    summary: String(data.summary || '').slice(0, 200),
    find: String(data.find ?? ''),
    replace: String(data.replace ?? ''),
  };
}

async function askModelForPatch(idea, content, retryNote = '') {
  const note = retryNote
    ? `\n\nمحاولة فاتت مالقيتش فيها بقعة صالحة: ${retryNote}\nخد بالك: "find" لازم يكون منسوخ حرفيًا من نص الملف فوق، سطر أو اتنين، ومش متكرر، و"replace" بنفس الشكل.`
    : '';
  const answer = await llm.complete({
    system: PATCH_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `التحسين المطلوب: ${idea.instruction}\n\nالملف ${idea.path}:\n${content}${note}`,
      },
    ],
  });
  return parsePatch(answer?.text);
}

// ---------- خط الأساس والرجوع التلقائي ----------

// قياس الحالة قبل الدمج: أخطاء آخر ٢٤ ساعة، ونسبة الرسائل اللي ملهاش رد.
export async function errorBaseline(now = new Date()) {
  const since = new Date(now.getTime() - 24 * 3600 * 1000);
  const { rows } = await query(
    `SELECT
       (SELECT count(*) FROM error_log WHERE created_at > $1)::int AS errors_24h,
       (SELECT count(*) FROM messages WHERE role = 'user' AND created_at > $1)::int AS user_msgs_24h,
       (SELECT count(*) FROM messages WHERE role = 'assistant' AND content <> '' AND created_at > $1)::int AS replies_24h`,
    [since],
  );
  const row = rows[0] || { errors_24h: 0, user_msgs_24h: 0, replies_24h: 0 };
  const userMsgs = Number(row.user_msgs_24h) || 0;
  const replies = Number(row.replies_24h) || 0;
  return {
    at: now.toISOString(),
    errors24h: Number(row.errors_24h) || 0,
    userMsgs24h: userMsgs,
    replies24h: replies,
    failureRate: userMsgs ? Math.max(0, userMsgs - replies) / userMsgs : 0,
  };
}

// بعد النشر: نفس القياس على المدة اللي عدت من النشر.
export async function afterDeployMetrics(deployAt, now = new Date()) {
  const since = new Date(deployAt);
  const { rows } = await query(
    `SELECT
       (SELECT count(*) FROM error_log WHERE created_at > $1)::int AS errors,
       (SELECT count(*) FROM messages WHERE role = 'user' AND created_at > $1)::int AS user_msgs,
       (SELECT count(*) FROM messages WHERE role = 'assistant' AND content <> '' AND created_at > $1)::int AS replies`,
    [since],
  );
  const row = rows[0] || { errors: 0, user_msgs: 0, replies: 0 };
  const userMsgs = Number(row.user_msgs) || 0;
  const replies = Number(row.replies) || 0;
  return {
    hoursSinceDeploy: Math.max(0.05, (now.getTime() - since.getTime()) / 3600000),
    errorsSinceDeploy: Number(row.errors) || 0,
    userMsgs,
    replies,
    failureRate: userMsgs ? Math.max(0, userMsgs - replies) / userMsgs : 0,
  };
}

// القرار: هل نرجّع التحسين؟ دالة نقية عشان تتختبر بالأرقام.
export function shouldRevert(baseline, after) {
  if (!baseline || !after) return { revert: false, why: 'no-baseline' };
  const baseErrors = Number(baseline.errors24h) || 0;
  const errors = Number(after.errorsSinceDeploy) || 0;
  const hours = Math.max(0.05, Number(after.hoursSinceDeploy) || 0.25);
  // المتوقع من نفس معدل الأساس في نفس المدة، بحد أدنى ٣ أخطاء عشان الضجيج
  // العادي مايعملش رجوع. لو الأساس نفسه فيه أخطاء، لازم الزيادة تبقى واضحة.
  const expected = (baseErrors / 24) * hours;
  if (errors >= Math.max(3, expected * 3 + 2)) {
    return { revert: true, why: 'errors', expected, errors };
  }
  const baseRate = Number(baseline.failureRate) || 0;
  const rate = Number(after.failureRate) || 0;
  // نسبة الردود الفاشلة: لازم عيّنة معقولة (٥ رسائل) وفرق واضح (٢٠ نقطة).
  if ((Number(after.userMsgs) || 0) >= 5 && rate > baseRate + 0.2) {
    return { revert: true, why: 'replies', baseRate, rate };
  }
  return { revert: false, why: 'ok', expected, errors };
}

// ---------- الدورة ----------

export async function openEdit() {
  const { rows } = await query(
    `SELECT id, branch, status, created_at FROM self_edits
      WHERE status IN ('pr_open','merged_waiting','deployed','reverting') ORDER BY id DESC LIMIT 1`,
  );
  return rows[0] || null;
}

// آخر محاولة: لو نجحت، الدورة الجاية بعد المدة المعتادة. لو فشلت (تستات أو
// موديل)، بنستنى شوية صغيرة ونحاول تاني بفكرة تانية بدل ما نضيّع ٦ ساعات.
async function lastCycle() {
  const { rows } = await query(
    "SELECT created_at, status FROM self_edits WHERE branch LIKE 'rafiq/%' ORDER BY id DESC LIMIT 1",
  );
  const row = rows[0];
  if (!row) return null;
  const failed = ['failed', 'rejected', 'closed'].includes(row.status);
  return { at: new Date(row.created_at), gapMinutes: failed ? config.improve.retryMinutes : config.improve.intervalHours * 60 };
}

// دورة كاملة: فكرة → بقعة → فرع وPR → بوابة → دمج. أي خطوة تفشل بتتسجل وبتوقف.
export async function runCycle({
  user,
  now = new Date(),
  ask = askModelForPatch,
  propose = proposeChange,
  merge = mergeEdit,
  read = readFile,
} = {}) {
  if (!config.improve.enabled) return { skipped: 'disabled' };
  if (!config.selfEdit.enabled) return { skipped: 'self_edit_off' };
  if (!user || user.role !== 'owner') return { skipped: 'no-owner' };
  const open = await openEdit();
  if (open) {
    // تعديل اتفتح عليه PR ولسه مفتوح: بنحاول ندمجه تاني بعد المدة بدل ما نقفل
    // الحلقة. البوابة هي اللي تقرر، ولو رفضت تاني بيتقفل كفاشل.
    const ageMinutes = (now.getTime() - new Date(open.created_at).getTime()) / 60000;
    if (open.status === 'pr_open' && ageMinutes >= config.improve.retryMinutes) {
      const retry = await merge({ user, id: open.id });
      if (!retry.ok) return { ok: false, resumed: true, id: open.id, branch: open.branch, error: retry.error };
      return { ok: true, resumed: true, id: open.id, branch: open.branch, tests: retry.tests };
    }
    return { skipped: 'in_flight', edit: open };
  }
  const last = await lastCycle();
  if (last && now.getTime() - last.at.getTime() < last.gapMinutes * 60 * 1000) {
    return { skipped: 'too_soon', last: last.at.toISOString(), gap_minutes: last.gapMinutes };
  }

  // الفكرة بتيجي من الـbacklog بالدليل، مش من ترتيب ثابت.
  const picked = await pickIdea(now);
  const idea = picked.idea;
  if (!idea) {
    logger.info('improve: no evidence-backed ideas left', { source: 'improve', mined: picked.mined });
    return { skipped: 'no-ideas', mined: picked.mined };
  }
  const pathCheck = checkPath(idea.path);
  if (!pathCheck.ok) {
    await markIdea(idea.key, 'skipped', pathCheck.error);
    return { ok: false, error: pathCheck.error, idea: idea.key };
  }

  let file;
  try {
    file = await read(idea.path);
  } catch (err) {
    await markIdea(idea.key, 'failed', `مش قادر أقرا ${idea.path}`);
    return { ok: false, error: `مش قادر أقرا ${idea.path}: ${String(err.message || err).slice(0, 120)}`, idea: idea.key };
  }

  // محاولتين بالكتير: لو الموديل رجّع JSON غلط أو نص مش موجود في الملف، بنقوله
  // الغلطة ونحاول تاني مرة واحدة، بدل ما نحرق الفكرة على أول إجابة وحشة.
  let patch = null;
  let applied = { ok: false, error: 'لسه مفيش محاولة.' };
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      patch = await ask(idea, file.content, lastError);
    } catch (err) {
      lastError = `الموديل مارجّعش تعديل صالح: ${String(err.message || err).slice(0, 140)}`;
      logger.warn('improve: patch attempt failed', { source: 'improve', idea: idea.key, attempt, error: lastError });
      continue;
    }
    applied = applyPatch(file.content, patch);
    if (applied.ok) break;
    lastError = applied.error;
  }
  if (!applied.ok) {
    await markIdea(idea.key, 'failed', lastError.slice(0, 180));
    logger.warn('improve: patch failed twice', { source: 'improve', idea: idea.key, error: lastError.slice(0, 140) });
    return { ok: false, idea: idea.key, error: lastError };
  }

  const summary = patch.summary || idea.title;
  const result = await propose({
    user,
    summary,
    files: [{ path: idea.path, content: applied.content }],
  });
  if (!result.ok) {
    await markIdea(idea.key, 'failed', String(result.error || '').slice(0, 120));
    return { ok: false, idea: idea.key, error: result.error };
  }

  const baseline = await errorBaseline(now);
  await query('UPDATE self_edits SET baseline = $2 WHERE id = $1', [result.id, JSON.stringify(baseline)]).catch(() => {});

  const merged = await merge({ user, id: result.id });
  // لو البوابة لسه بتستنى نتيجة التستات على جيت هاب، الفكرة تفضل مفتوحة:
  // الدورة الجاية بتحاول تدمج تاني بدل ما نعتبرها فاشلة وهي لسه بتتست.
  if (!merged.ok && merged.pending) {
    return {
      ok: false,
      pending: true,
      idea: idea.key,
      id: result.id,
      branch: result.branch,
      pr_number: result.pr_number,
      error: merged.error,
    };
  }
  await markIdea(idea.key, merged.ok ? 'done' : 'failed', merged.ok ? '' : String(merged.error || '').slice(0, 120));
  if (!merged.ok) {
    return { ok: false, idea: idea.key, id: result.id, branch: result.branch, pr_number: result.pr_number, error: merged.error };
  }
  logger.info('improve: merged', { source: 'improve', id: result.id, tests: merged.tests, idea: idea.key });
  return {
    ok: true,
    idea: idea.key,
    evidence: idea.evidence,
    summary,
    id: result.id,
    branch: result.branch,
    pr_number: result.pr_number,
    tests: merged.tests,
    baseline,
  };
}

// ---------- الرجوع ----------

// بيرجّع ملفات التحسين للي كانت عليه، على فرع جديد، من نفس البوابة.
export async function revertEdit({ user, id, reason = '', propose = proposeChange, merge = mergeEdit } = {}) {
  const { rows } = await query(
    "SELECT id, branch, summary, files, status, baseline FROM self_edits WHERE id = $1",
    [Number(id) || 0],
  );
  const edit = rows[0];
  if (!edit) return { ok: false, error: 'مفيش تحسين بالرقم ده.' };
  if (!['merged_waiting', 'deployed', 'verified', 'reverting'].includes(edit.status)) {
    return { ok: false, error: `التحسين ده حالته ${edit.status}، مفيش حاجة أرجّعها.` };
  }
  const files = Array.isArray(edit.files) ? edit.files : [];
  const restore = files
    .filter((file) => typeof file.previous === 'string' && file.path)
    .map((file) => ({ path: file.path, content: file.previous }));
  if (!restore.length) return { ok: false, error: 'مفيش نسخة قديمة محفوظة للتحسين ده.' };

  await query("UPDATE self_edits SET status = 'reverting' WHERE id = $1", [edit.id]);
  const result = await propose({
    user,
    summary: `رجوع التحسين #${edit.id}: ${String(edit.summary || '').slice(0, 80)}`,
    files: restore,
  });
  if (!result.ok) {
    await query("UPDATE self_edits SET status = 'deployed' WHERE id = $1", [edit.id]);
    return { ok: false, error: result.error };
  }
  const merged = await merge({ user, id: result.id });
  if (!merged.ok) {
    await query("UPDATE self_edits SET status = 'deployed' WHERE id = $1", [edit.id]);
    return { ok: false, id: result.id, branch: result.branch, error: merged.error };
  }
  await query(
    "UPDATE self_edits SET status = 'reverted', reverted_at = now(), reason = $2, revert_of = $1 WHERE id = $1",
    [edit.id, String(reason || 'الحالة اتدهورت بعد الدمج').slice(0, 200)],
  );
  logger.warn('improve: reverted', { source: 'improve', id: edit.id, revert_pr: result.pr_number, reason });
  return { ok: true, id: result.id, branch: result.branch, pr_number: result.pr_number, tests: merged.tests, reverted: edit.id };
}

// ---------- بيتنادى من السكجولر ----------

// بيدور على تحسينات اتدمجت ولسه محتاجة تأكيد: بعد ما النشر يخلص بنقيس
// الحالة، ولو بقت أسوأ من خط الأساس بنرجّع تلقائيًا.
export async function tickImprovements(now = new Date(), { revert = revertEdit } = {}) {
  if (!config.improve.enabled) return { skipped: 'disabled' };
  const { rows } = await query(
    `SELECT id, branch, status, baseline, deploy_started_at
       FROM self_edits
      WHERE status IN ('merged_waiting','deployed') AND baseline IS NOT NULL
      ORDER BY id LIMIT 5`,
  );
  const done = [];
  for (const row of rows) {
    if (row.status === 'merged_waiting') {
      const health = await healthAfterDeploy({ maxUptimeSeconds: 15 * 60 }).catch(() => ({ ok: false }));
      if (!health.ok) continue; // النشر لسه مخلصش
      await query("UPDATE self_edits SET status = 'deployed', deploy_started_at = now() WHERE id = $1", [row.id]);
      done.push({ id: row.id, status: 'deployed' });
      continue;
    }
    const deployAt = row.deploy_started_at ? new Date(row.deploy_started_at) : new Date(now.getTime() - 3600000);
    if (now.getTime() - deployAt.getTime() < config.improve.observeMinutes * 60 * 1000) continue;
    const after = await afterDeployMetrics(deployAt, now);
    const verdict = shouldRevert(row.baseline, after);
    if (verdict.revert) {
      const undone = await revert({ user: await ownerForLoop(), id: row.id, reason: `الحالة اتدهورت بعد الدمج (${verdict.why})` });
      done.push({ id: row.id, status: undone.ok ? 'reverted' : 'revert_failed', error: undone.error });
      continue;
    }
    await query("UPDATE self_edits SET status = 'verified', verified_at = now() WHERE id = $1", [row.id]);
    done.push({ id: row.id, status: 'verified' });
  }
  return done.length ? { checked: done } : { skipped: 'nothing to check' };
}

// بيتنادى من السكجولر كل تيك: لو مفيش تحسين شغال والوقت عدّى، بيبدأ دورة.
// كل الشروط (التغيير الواحد، المدة، وجود تعديل مفتوح) جوه runCycle نفسه.
export async function tickCycle(now = new Date()) {
  if (!config.improve.enabled) return { skipped: 'disabled' };
  if (!config.selfEdit.enabled) return { skipped: 'self_edit_off' };
  const owner = await ownerForLoop();
  if (!owner) return { skipped: 'no-owner' };
  return runCycle({ user: owner, now });
}

// chat_id و timezone لازم يكونوا في الـSELECT: من غيرهم الملخص اليومي كان
// بيرجع "no-owner-chat" كل تيك بهدوء، والملخص عمره ما اتبعت.
export async function ownerForLoop() {
  const { rows } = await query(
    "SELECT id, display_name, role, chat_id, timezone FROM users WHERE role = 'owner' LIMIT 1",
  );
  return rows[0] || null;
}

// ---------- ملخص يومي واحد ----------

// الملخص اليومي على الخطة المجانية: السيرفر بينام لما مفيش استخدام، وساعة
// الملخص (٢١:٠٠ بتوقيت مصر) كانت بتفوت وهو نايم فالملخص كان بيضيع خالص.
// القرار هنا بيتحسب بتوقيت مصر مش بتوقيت السيرفر، ولو يوم فات من غير ملخص
// بيتبعت أول ما التطبيق يصحى (تعويض) بدل ما يتوه.
export function digestDue({ now, tz = config.timezone, digestAt = config.improve.digestAt, lastDay = null }) {
  const parts = partsInTz(now, tz);
  const day = dayKey(now, tz);
  const hour = Number(String(digestAt).split(':')[0]);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return { due: false, day, reason: 'bad-hour' };
  if (lastDay === day) return { due: false, day, reason: 'already-sent' };
  if (parts.hour >= hour) return { due: true, day, catchup: false };
  if (lastDay && lastDay < day) return { due: true, day, catchup: true };
  return { due: false, day, reason: 'not-yet' };
}

export async function dailyDigest(now = new Date()) {
  if (!config.improve.enabled) return { skipped: 'disabled' };
  const owner = await ownerForLoop();
  const tz = owner?.timezone || config.timezone;
  const lastDay = await setting('improve_digest_day');
  const due = digestDue({ now, tz, digestAt: config.improve.digestAt, lastDay });
  if (!due.due) return { skipped: due.reason };
  const day = due.day;
  const { rows } = await query(
    `SELECT id, summary, status, pr_number, reason FROM self_edits
      WHERE created_at > now() - interval '24 hours' ORDER BY id DESC LIMIT 10`,
  );
  const merged = rows.filter((row) => ['merged_waiting', 'deployed', 'verified'].includes(row.status));
  const reverted = rows.filter((row) => row.status === 'reverted');
  const rejected = rows.filter((row) => ['rejected', 'failed'].includes(row.status));
  if (!rows.length) {
    await setSetting('improve_digest_day', day);
    return { skipped: 'nothing-to-say' };
  }
  const lines = ['**رفيق النهاردة**'];
  if (merged.length) {
    lines.push(`اتدمج ${merged.length} تحسين:`);
    for (const row of merged.slice(0, 5)) lines.push(`- ${row.summary} (#${row.id})`);
  }
  if (reverted.length) {
    lines.push(`رجّعت ${reverted.length} تحسين لأن الحالة اتدهورت:`);
    for (const row of reverted.slice(0, 3)) lines.push(`- ${row.summary} (#${row.id})`);
  }
  if (rejected.length) lines.push(`جربت ${rejected.length} تعديل والتستات رفضتهم.`);
  // حالة الـbacklog: المستخدم يعرف إن فيه أفكار مستنية أو إن الحلقة وقفت
  // لأن مفيش دليل جديد، بدل ما يفتكر إنها شغالة وهي واقفة.
  const backlog = await readBacklog();
  const pending = backlog.filter((item) => item.status === 'pending').length;
  lines.push(pending ? `فاضل ${pending} فكرة في القايمة.` : 'مفيش أفكار جديدة بدليل — محتاج أدوّر في مكان تاني.');
  // الاقتراحات اللي بتغيّر سلوك رفيق أو تلمس بياناته: سطر واحد كل واحدة،
  // ومش بتتنفذ غير لما المالك يوافق.
  const proposals = backlog.filter((item) => item.status === 'proposal');
  if (proposals.length) {
    lines.push(`عندي ${proposals.length} اقتراح مستني موافقتك:`);
    for (const item of proposals.slice(0, 3)) lines.push(`- ${item.title} (${item.source_name || 'مصدر'})`);
  }
  try {
    const stats = JSON.parse((await setting(SOURCE_STATS_KEY)) || '{}');
    if (stats.day === day) {
      lines.push(`مصادر النهاردة: ${stats.scanned || 0} مادة، عدّى الفلتر ${stats.matched || 0}، دخل القايمة ${stats.added || 0}.`);
    }
  } catch {
    // إحصاء المصادر مش أساسي؛ لو اتكسر الملخص يطلع عادي.
  }
  if (!owner?.chat_id) return { skipped: 'no-owner-chat' };
  const { sendText } = await import('./telegram-api.js');
  await sendText(owner.chat_id, lines.join('\n'));
  await setSetting('improve_digest_day', day);
  return { sent: lines.length };
}




