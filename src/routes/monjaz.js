// موديول «منجز» جوه رفيق: تاسكات، مشاريع، وقرارات اجتماعات.
// كل حاجة هنا مكتفية بذاتها: الجداول بتتعمل أول استخدام (IF NOT EXISTS)،
// والـAPI محمي بمفتاح من البيئة (MONJAZ_API_KEY) — مفيش مفتاح في الكود.
import crypto from 'node:crypto';
import { syncTaskStatus } from '../tools/monjaz.js';
import { query } from '../db.js';
import { readBody, sendJson } from '../http.js';
import { logger } from '../logger.js';
import { escapeHtml } from '../web/pages.js';
import { page } from '../web/app.js';
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, readSession, sessionSecret } from '../web/auth.js';

const TZ = 'Africa/Cairo';

// ---------- الجداول ----------

let tablesReady = false;

async function ensureTables() {
  if (tablesReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS monjaz_tasks (
      id          text PRIMARY KEY,
      title       text NOT NULL,
      project     text NOT NULL DEFAULT '',
      status      text NOT NULL DEFAULT 'open',
      owner       text NOT NULL DEFAULT '',
      owner_key   text NOT NULL DEFAULT '',
      opened_at   date,
      closed_at   date,
      source      text NOT NULL DEFAULT 'snapshot',
      updated_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
  await query('CREATE INDEX IF NOT EXISTS monjaz_tasks_owner_idx ON monjaz_tasks (owner_key, status)');
  await query('CREATE INDEX IF NOT EXISTS monjaz_tasks_project_idx ON monjaz_tasks (project)');
  await query(`
    CREATE TABLE IF NOT EXISTS monjaz_items (
      id          text PRIMARY KEY,
      task_id     text NOT NULL REFERENCES monjaz_tasks(id) ON DELETE CASCADE,
      title       text NOT NULL,
      done        boolean NOT NULL DEFAULT false,
      position    integer NOT NULL DEFAULT 0,
      source      text NOT NULL DEFAULT 'manual',
      updated_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
  await query('CREATE INDEX IF NOT EXISTS monjaz_items_task_idx ON monjaz_items (task_id, position)');
  await query(`
    CREATE TABLE IF NOT EXISTS monjaz_meetings (
      id          text PRIMARY KEY,
      title       text NOT NULL DEFAULT '',
      occurred_at date,
      decisions   jsonb NOT NULL DEFAULT '[]'::jsonb,
      confirmed   boolean NOT NULL DEFAULT true,
      source      text NOT NULL DEFAULT 'snapshot',
      updated_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
  tablesReady = true;
}

// ---------- تطبيع القيم ----------

const CLOSED_WORDS = ['closed', 'done', 'completed', 'مقفول', 'مغلق', 'اتقفل', 'مكتمل', 'منتهي'];

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function statusKey(value) {
  const v = text(value, 40).toLowerCase();
  if (!v) return 'open';
  return CLOSED_WORDS.some((word) => v.includes(word)) ? 'closed' : 'open';
}

function ownerKey(value) {
  const v = text(value, 80).toLowerCase();
  if (!v) return '';
  const mine = ['ahmed', 'ahmed elrefaie', 'المالك', 'المالك الرفاعي', 'me', 'أنا'];
  return mine.includes(v) ? 'ahmed' : v;
}

function dateOrNull(value) {
  const raw = text(value, 40);
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

// ---------- تصنيف المشروع ----------

// نفس قواعد شيت «مُنجَز» (تبويب القواعد A2:B22): أول قاعدة بتطابق هي اللي
// بتحدد المشروع، المطابقة مش بتفرق بين حروف كبيرة وصغيرة، والافتراضي «شخصي».
const PROJECT_RULES = [
  [/amon_archive|Amon archive/i, 'أمون بلاست'],
  [/\bSafe\b|سيف|hts_safe|\bBCC\b/i, 'سيف'],
  [/مياه|CWC|NMISBL|سوهاج|Sohag|تحصيلي|TAHSILI/i, 'مياه القاهرة'],
  [/مرسل|Mursil|\bETA\b|الفاتورة الإلكترونية/i, 'مرسل'],
  [/بالعربي يا هندسة|على قناة/i, 'القنوات'],
  [/زكاة|ZATCA|الفوترة|فوترة|Khatam|كحتم|الموجة/i, 'الزكاة/ZATCA'],
  [/حصاد|HASAD/i, 'حصاد'],
  [/حصر|Hasr/i, 'حصر'],
  [/رصد |Rasd/i, 'رصد'],
  [/\bOCC\b/i, 'OCC'],
  [/DTB|البوابة الموحدة/i, 'DTB'],
  [/رفيق|Rafiq|Refaie Engine|Piston/i, 'رفيق'],
  [/أرشيف|ارشيف|Archive/i, 'الأرشيف'],
  [/يوتيوب|YouTube/i, 'القنوات'],
  [/انترفيو SME|REACH Group|ssc-hr/i, 'الوظايف والفريلانس'],
  [/أمون|امون|Amon|المصنع|مصنع|factory|Factory|محمد|بلاستيك|plastic|toll|غسيل|البورتال|اليومية|المرتبات|كروت تهاني|توت عنخ آمون|كجم|Operation Research/i, 'أمون بلاست'],
  [/فريق HTS|سبورة|لائحة|HTS Unified|HTS schemas|\bHTS\b|جروب واتساب|7070/i, 'مهام فريق HTS'],
  [/Google Drive|درايف|تيشيرت|iPhone|آيفون|ريلمي|كارت دولي/i, 'شخصي'],
  [/قناة يوتيوب|قناة بالعربي|قنوات|بلاي ليست|Spotify|سبوتيفاي|شورت|فيديو|Billing/i, 'القنوات'],
  [/وظيف|Jobs|jobs|فريلانس|مستقل|Mostaql|Upwork|CV|بورتفوليو|Portfolio|LinkedIn|لينكد\s*إن|انترفيو|مجندة|راتب|Salary|تقديم|سيرة ذاتية|عرض على مشروع|داتا|بيع مجموعات|دخل من الموبايل/i, 'الوظايف والفريلانس'],
  [/كورس|دورة|تعلم|OIC|OCI|شهادة|شهادات|مذاكرة|كتاب|English|إنجليزي|مؤتمر|مؤتمرات|Chess|شطرنج|Node\.js|interview question/i, 'التعلم'],
];

export function classifyProject(title) {
  const value = String(title || '');
  if (!value.trim()) return 'شخصي';
  for (const [pattern, project] of PROJECT_RULES) if (pattern.test(value)) return project;
  return 'شخصي';
}

// ---------- الكتابة ----------

async function upsertTasks(items) {
  let saved = 0;
  const skipped = [];
  for (const item of Array.isArray(items) ? items : []) {
    const id = text(item?.id, 120);
    const title = text(item?.title, 400);
    if (!id || !title) {
      skipped.push(id || title || '(بدون)');
      continue;
    }
    const status = statusKey(item?.status);
    await query(
      `INSERT INTO monjaz_tasks (id, title, project, status, owner, owner_key, opened_at, closed_at, source, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         project = EXCLUDED.project,
         status = EXCLUDED.status,
         owner = EXCLUDED.owner,
         owner_key = EXCLUDED.owner_key,
         opened_at = COALESCE(EXCLUDED.opened_at, monjaz_tasks.opened_at),
         closed_at = CASE WHEN EXCLUDED.status = 'closed'
                          THEN COALESCE(EXCLUDED.closed_at, monjaz_tasks.closed_at, (now() AT TIME ZONE $10)::date)
                          ELSE NULL END,
         source = EXCLUDED.source,
         updated_at = now()`,
      [id, title, text(item?.project, 120) || classifyProject(title), status, text(item?.owner, 120), ownerKey(item?.owner),
        dateOrNull(item?.opened_at), dateOrNull(item?.closed_at), text(item?.source, 60) || 'snapshot', TZ],
    );
    saved += 1;
  }
  return { saved, skipped };
}

// اللقطة ممكن تعلّم اللي مش موجود فيها إنه اتقفل — بس بطلب صريح من المرسل.
async function closeMissing(ids) {
  const list = (Array.isArray(ids) ? ids : []).map((id) => text(id, 120)).filter(Boolean);
  const { rowCount } = await query(
    `UPDATE monjaz_tasks
        SET status = 'closed',
            closed_at = COALESCE(closed_at, (now() AT TIME ZONE $2)::date),
            updated_at = now()
      WHERE status = 'open' AND NOT (id = ANY($1::text[]))`,
    [list, TZ],
  );
  return rowCount || 0;
}

async function upsertMeeting(meeting) {
  const id = text(meeting?.id, 120);
  if (!id) throw new Error('meeting id required');
  const decisions = Array.isArray(meeting?.decisions)
    ? meeting.decisions.map((d) => (typeof d === 'string' ? { text: text(d, 800) } : {
      text: text(d?.text || d?.decision || d?.title, 800),
      owner: text(d?.owner, 120),
      task_id: text(d?.task_id, 120),
    })).filter((d) => d.text)
    : [];
  await query(
    `INSERT INTO monjaz_meetings (id, title, occurred_at, decisions, confirmed, source, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6, now())
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       occurred_at = COALESCE(EXCLUDED.occurred_at, monjaz_meetings.occurred_at),
       decisions = EXCLUDED.decisions,
       confirmed = EXCLUDED.confirmed,
       source = EXCLUDED.source,
       updated_at = now()`,
    [id, text(meeting?.title, 300), dateOrNull(meeting?.date || meeting?.occurred_at),
      JSON.stringify(decisions), meeting?.confirmed === false ? false : true,
      text(meeting?.source, 60) || 'snapshot'],
  );
  return decisions.length;
}

// ---------- النقاط (sub-items) ----------

// معرّف ثابت للنقطة لو مفيش id: نفس التاسك + نفس العنوان = نفس النقطة،
// عشان التحديث المتكرر مايعملش نسخ مكررة.
function itemId(taskId, title, index) {
  return 'i' + crypto.createHash('sha1').update(`${taskId}|${title}|${index}`).digest('hex').slice(0, 15);
}

async function upsertItems(taskId, items, replace = true) {
  const clean = (Array.isArray(items) ? items : [])
    .map((it, index) => ({
      id: text(it?.id, 80) || itemId(taskId, text(it?.title, 300), index),
      title: text(it?.title, 300),
      done: it?.done === true,
      position: index,
      source: text(it?.source, 40) || 'manual',
    }))
    .filter((it) => it.title);
  if (replace) await query('DELETE FROM monjaz_items WHERE task_id = $1', [taskId]);
  for (const it of clean) {
    await query(
      `INSERT INTO monjaz_items (id, task_id, title, done, position, source, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (id) DO UPDATE SET task_id = EXCLUDED.task_id, title = EXCLUDED.title,
         done = EXCLUDED.done, position = EXCLUDED.position, source = EXCLUDED.source, updated_at = now()`,
      [it.id, taskId, it.title, it.done, it.position, it.source],
    );
  }
  return clean.length;
}

// النسبة محسوبة من النقاط نفسها (مش رقم مكتوب بإيد).
async function itemsProgress(taskIds = null) {
  const { rows } = await query(
    `SELECT task_id, id, title, done, position
       FROM monjaz_items
      WHERE ($1::text[] IS NULL OR task_id = ANY($1::text[]))
      ORDER BY task_id, position, id`,
    [taskIds && taskIds.length ? taskIds : null],
  );
  const map = new Map();
  for (const row of rows) {
    const entry = map.get(row.task_id) || { items: [], total: 0, done: 0, percent: 0 };
    entry.items.push(row);
    entry.total += 1;
    if (row.done) entry.done += 1;
    entry.percent = Math.round((entry.done / entry.total) * 100);
    map.set(row.task_id, entry);
  }
  return map;
}

async function toggleItem(itemIdValue, done) {
  const { rows } = await query(
    'UPDATE monjaz_items SET done = $2, updated_at = now() WHERE id = $1 RETURNING task_id, id, done',
    [text(itemIdValue, 80), done === true],
  );
  const row = rows[0] || null;
  // التاسك بيتقفل/يتفتح مع آخر نقطة.
  if (row) await syncTaskStatus(row.task_id).catch(() => {});
  return row;
}

// ---------- القراءة ----------

const EMPTY_SUMMARY = { total: 0, open: 0, closed: 0, closed_month: 0, avg_open_days: null, overdue_14: 0 };

async function summaryFor(ownerFilter = null) {
  const { rows } = await query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'open')::int AS open,
            count(*) FILTER (WHERE status = 'closed')::int AS closed,
            count(*) FILTER (WHERE status = 'closed'
                              AND closed_at >= date_trunc('month', (now() AT TIME ZONE $2))::date)::int AS closed_month,
            round(avg(EXTRACT(EPOCH FROM (now() - opened_at::timestamptz)) / 86400.0)
                  FILTER (WHERE status = 'open' AND opened_at IS NOT NULL)::numeric, 1) AS avg_open_days,
            count(*) FILTER (WHERE status = 'open'
                              AND opened_at IS NOT NULL
                              AND opened_at < (now() AT TIME ZONE $2)::date - 14)::int AS overdue_14
       FROM monjaz_tasks
      WHERE ($1::text IS NULL OR owner_key = $1)`,
    [ownerFilter, TZ],
  );
  return rows[0] || EMPTY_SUMMARY;
}

async function projectsList() {
  const { rows } = await query(
    `SELECT COALESCE(NULLIF(project, ''), 'بدون مشروع') AS project,
            count(*)::int AS total,
            count(*) FILTER (WHERE status = 'open')::int AS open,
            count(*) FILTER (WHERE status = 'closed')::int AS closed
       FROM monjaz_tasks
      GROUP BY 1
      ORDER BY 2 DESC, 1 ASC`,
  );
  return rows;
}

async function listTasks({ ownerFilter = null, project = null, status = null, limit = 200 } = {}) {
  const { rows } = await query(
    `SELECT id, title, project, status, owner, owner_key, opened_at, closed_at,
            GREATEST(0, ((now() AT TIME ZONE $5)::date - opened_at))::int AS age_days
       FROM monjaz_tasks
      WHERE ($1::text IS NULL OR owner_key = $1)
        AND ($2::text IS NULL OR COALESCE(NULLIF(project, ''), 'بدون مشروع') = $2)
        AND ($3::text IS NULL OR status = $3)
      ORDER BY (status = 'open') DESC, opened_at ASC NULLS LAST, id ASC
      LIMIT $4`,
    [ownerFilter, project, status, Math.min(Math.max(Number(limit) || 200, 1), 500), TZ],
  );
  return rows;
}

async function recentMeetings(limit = 5) {
  const { rows } = await query(
    `SELECT id, title, occurred_at, decisions, confirmed, updated_at
       FROM monjaz_meetings
      ORDER BY COALESCE(occurred_at, updated_at::date) DESC, updated_at DESC
      LIMIT $1`,
    [Math.min(Math.max(Number(limit) || 5, 1), 50)],
  );
  return rows;
}

// ---------- الصفحة ----------

const L = {
  ar: {
    title: 'منجز',
    intro: 'تاسكات المشاريع ومين عليه الدور، وقرارات الاجتماعات اللي اتأكدت.',
    tab_ahmed: 'المالك',
    tab_all: 'الكل',
    total: 'إجمالي التاسكات',
    open: 'مفتوح',
    closed: 'اتقفل',
    closed_month: 'اتقفل الشهر ده',
    rate: 'نسبة الإغلاق',
    avg_age: 'متوسط عمر المفتوح',
    overdue: 'متأخر أكتر من ١٤ يوم',
    day: 'يوم',
    project: 'المشروع',
    filter: 'فلتر',
    all_projects: 'كل المشاريع',
    task: 'التاسك',
    status: 'الحالة',
    opened: 'اتفتح في',
    age: 'كام يوم',
    owner: 'عليه الدور',
    by_project: 'لكل مشروع',
    meetings: 'آخر قرارات الاجتماعات',
    no_meetings: 'مفيش اجتماعات متسجلة لسه.',
    no_tasks: 'مفيش تاسكات في الاختيار ده.',
    updated: 'آخر تحديث',
    status_open: 'مفتوح',
    status_closed: 'اتقفل',
    empty: 'لسه مفيش داتا — أول ما تتستقبل لقطة تاسكات الأرقام هتظهر هنا.',
    yours: 'أرقامك انت',
    on_you: 'عليك انت',
    on_you_hint: 'تاسك مفتوح باسمك',
    progress: 'الإنجاز',
    points: 'نقاط كل تاسك',
    no_points: 'مفيش نقاط مسجلة لسه.',
    mark_done: 'علّم إنها خلصت',
    mark_undone: 'ارجّعها ناقصة',
    pct_of: 'خلص منها',
  },
  en: {
    title: 'Monjaz',
    intro: 'Project tasks, who owns what, and confirmed meeting decisions.',
    tab_ahmed: 'Owner',
    tab_all: 'All',
    total: 'Total tasks',
    open: 'Open',
    closed: 'Closed',
    closed_month: 'Closed this month',
    rate: 'Closure rate',
    avg_age: 'Avg open age',
    overdue: 'Overdue 14+ days',
    day: 'days',
    project: 'Project',
    filter: 'Filter',
    all_projects: 'All projects',
    task: 'Task',
    status: 'Status',
    opened: 'Opened',
    age: 'Days',
    owner: 'Owner',
    by_project: 'By project',
    meetings: 'Latest meeting decisions',
    no_meetings: 'No meetings recorded yet.',
    no_tasks: 'No tasks in this selection.',
    updated: 'Last update',
    status_open: 'Open',
    status_closed: 'Closed',
    empty: 'No data yet — the numbers appear once a task snapshot arrives.',
    yours: 'Your numbers',
    on_you: 'On you',
    on_you_hint: 'open tasks in your name',
    progress: 'Progress',
    points: 'Task items',
    no_points: 'No items recorded yet.',
    mark_done: 'Mark done',
    mark_undone: 'Mark not done',
    pct_of: 'done',
  },
};

function fmtDate(value, lang) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return escapeHtml(String(value).slice(0, 10));
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-EG', {
    timeZone: TZ, day: 'numeric', month: 'short',
  }).format(date);
}

export function monjazPage({
  user, summary, ahmed = null, projects = [], tasks = [], meetings = [], tab = 'ahmed',
  project = '', lang = 'ar', theme = 'light', updatedAt = null, progress = new Map(), csrf = '',
}) {
  const code = lang === 'en' ? 'en' : 'ar';
  const s = L[code];
  const num = (n) => new Intl.NumberFormat('en-GB').format(Number(n) || 0);
  const mine = ahmed || summary;
  const mineRate = mine.total ? Math.round((mine.closed / mine.total) * 100) : 0;
  const pct = (value) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  const bar = (value) => `<div class="mj-bar" role="img" aria-label="${pct(value)}٪"><span style="width:${pct(value)}%"></span></div>`;

  const bigCard = (label, value, hint = '', extra = '') => `<div class="mj-big ${extra}"><span class="mj-k">${escapeHtml(label)}</span><strong class="mj-big-v num">${escapeHtml(value)}</strong>${hint ? `<span class="mj-h">${escapeHtml(hint)}</span>` : ''}</div>`;

  const tabLink = (key, label) => `<a class="mj-tab${tab === key ? ' is-on' : ''}" href="/web/monjaz?tab=${key}${project ? `&project=${encodeURIComponent(project)}` : ''}">${escapeHtml(label)}</a>`;

  const projectOptions = [`<option value="">${escapeHtml(s.all_projects)}</option>`]
    .concat(projects.map((p) => `<option value="${escapeHtml(p.project)}"${p.project === project ? ' selected' : ''}>${escapeHtml(p.project)} (${num(p.open)}/${num(p.total)})</option>`))
    .join('');

  const rows = tasks.map((task) => {
    const closed = task.status === 'closed';
    const prog = progress.get(task.id);
    const progressCell = prog && prog.total
      ? `<div class="mj-prog">${bar(prog.percent)}<b>${num(prog.percent)}٪</b> <span class="mj-h">${num(prog.done)}/${num(prog.total)}</span></div>`
      : '<span class="mj-h">—</span>';
    return `<tr class="${closed ? 'mj-closed' : ''}">
      <td class="mj-t">${escapeHtml(task.title)}</td>
      <td class="mj-p">${escapeHtml(task.project || '—')}</td>
      <td>${progressCell}</td>
      <td><span class="mj-badge ${closed ? 'mj-b-closed' : 'mj-b-open'}">${escapeHtml(closed ? s.status_closed : s.status_open)}</span></td>
      <td class="mj-d">${escapeHtml(fmtDate(task.opened_at, code))}</td>
      <td class="mj-a">${closed ? '—' : num(task.age_days)}</td>
    </tr>`;
  }).join('');

  const taskBlocks = tasks
    .filter((task) => (progress.get(task.id) || {}).total)
    .map((task) => {
      const prog = progress.get(task.id);
      const points = prog.items.map((item) => `<li class="${item.done ? 'is-done' : ''}">
        <form method="post" action="/web/monjaz/item">
          <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
          <input type="hidden" name="id" value="${escapeHtml(item.id)}">
          <input type="hidden" name="done" value="${item.done ? '0' : '1'}">
          <button type="submit" class="mj-check" aria-label="${escapeHtml(item.done ? s.mark_undone : s.mark_done)}" title="${escapeHtml(item.done ? s.mark_undone : s.mark_done)}">${item.done ? '✓' : '○'}</button>
        </form>
        <span class="mj-item-t">${escapeHtml(item.title)}</span>
      </li>`).join('');
      return `<article class="mj-task">
        <header><strong>${escapeHtml(task.title)}</strong><span class="mj-pct">${num(prog.percent)}٪</span></header>
        ${bar(prog.percent)}
        <p class="mj-h">${escapeHtml(s.pct_of)} ${num(prog.done)}/${num(prog.total)}</p>
        <ul class="mj-items">${points}</ul>
      </article>`;
    }).join('');

  const meetingBlocks = meetings.map((meeting) => {
    const list = Array.isArray(meeting.decisions) ? meeting.decisions : [];
    const items = list.map((d) => `<li>${escapeHtml(d.text || d)}</li>`).join('');
    return `<article class="mj-meet">
      <header><strong>${escapeHtml(meeting.title || meeting.id)}</strong><span class="mj-d">${escapeHtml(fmtDate(meeting.occurred_at, code))}</span></header>
      ${items ? `<ul>${items}</ul>` : `<p class="mj-h">${escapeHtml(s.no_meetings)}</p>`}
    </article>`;
  }).join('');

  const body = `
  <style>
    .mj-wrap { display: flex; flex-direction: column; gap: 18px; color: var(--text, inherit); }
    .mj-tabs { display: flex; gap: 8px; }
    .mj-tab { flex: 1; text-align: center; padding: 12px 10px; border-radius: 12px; border: 1px solid var(--border, #DDE3EA); text-decoration: none; color: inherit; font-weight: 600; min-height: 44px; display: flex; align-items: center; justify-content: center; }
    .mj-tab.is-on { background: var(--chat-send, #008069); border-color: var(--chat-send, #008069); color: #fff; }
    .mj-hero { border: 1px solid var(--border, #DDE3EA); border-radius: 16px; padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 10px; }
    .mj-hero-k { font-size: 13px; opacity: .7; }
    .mj-hero-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .mj-big { border-radius: 12px; padding: 10px 12px; background: var(--surface-2, #EEF1F5); display: flex; flex-direction: column; gap: 2px; }
    .mj-big.mj-on { background: var(--chat-send, #008069); color: #fff; }
    .mj-big.mj-on .mj-k, .mj-big.mj-on .mj-h { color: rgba(255,255,255,.85); }
    .mj-big-v { font-size: 34px; line-height: 1.1; font-weight: 700; font-family: var(--font-latin, system-ui), var(--font-body, sans-serif); font-variant-numeric: tabular-nums; }
    .mj-card { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
    .mj-k { font-size: 13px; opacity: .72; }
    .mj-v { font-size: 26px; line-height: 1.15; }
    .mj-h { font-size: 12px; opacity: .66; margin: 0; }
    .mj-filter { display: flex; gap: 8px; align-items: end; }
    .mj-filter label { flex: 1; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
    .mj-filter select { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--border, #DDE3EA); background: transparent; color: inherit; font: inherit; }
    .mj-filter button { min-height: 44px; padding: 0 16px; border-radius: 10px; border: 1px solid var(--border, #DDE3EA); background: transparent; color: inherit; font: inherit; }
    .mj-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    table.mj { width: 100%; border-collapse: collapse; font-size: 14px; }
    table.mj th { text-align: start; font-weight: 600; font-size: 12px; opacity: .7; padding: 8px 6px; border-bottom: 1px solid var(--border, #DDE3EA); white-space: nowrap; }
    table.mj td { padding: 10px 6px; border-bottom: 1px solid var(--border, #DDE3EA); vertical-align: top; }
    .mj-t { min-width: 160px; }
    .mj-p, .mj-d, .mj-a { white-space: nowrap; opacity: .8; }
    tr.mj-closed .mj-t { opacity: .55; text-decoration: line-through; }
    .mj-badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 12px; white-space: nowrap; }
    .mj-b-open { background: color-mix(in srgb, var(--warn, #8A5A10) 16%, transparent); color: var(--warn, #8A5A10); }
    .mj-b-closed { background: color-mix(in srgb, var(--ok, #17703C) 16%, transparent); color: var(--ok, #17703C); }
    .mj-meet { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; margin-bottom: 10px; }
    .mj-meet header { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
    .mj-meet ul { margin: 0; padding-inline-start: 18px; }
    .mj-meet li { margin: 4px 0; }
    .mj-bar { height: 8px; border-radius: 999px; background: var(--surface-2, #EEF1F5); overflow: hidden; }
    .mj-bar span { display: block; height: 100%; background: var(--chat-send, #008069); border-radius: 999px; }
    .mj-prog { display: flex; align-items: center; gap: 8px; min-width: 130px; }
    .mj-prog .mj-bar { flex: 1; min-width: 60px; }
    .mj-task { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; margin-bottom: 10px; display: flex; flex-direction: column; gap: 6px; }
    .mj-task header { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
    .mj-pct { font-weight: 700; font-variant-numeric: tabular-nums; }
    .mj-items { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .mj-items li { display: flex; align-items: flex-start; gap: 8px; }
    .mj-items form { margin: 0; }
    .mj-check { width: 30px; height: 30px; min-height: 0; padding: 0; border-radius: 999px; border: 1px solid var(--border, #DDE3EA); background: transparent; color: var(--ok, #17703C); font-size: 15px; line-height: 1; cursor: pointer; }
    /* النقط اللي خلصت: علامة ✓ + لون باهت. الشطب على العربي بيقص الحروف ويصعّب القراية. */
    .mj-items li.is-done .mj-item-t { text-decoration: none; opacity: .55; }
    @media (min-width: 720px) { .mj-hero-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
  </style>
  <div class="mj-wrap">
    <h1>${escapeHtml(s.title)}</h1>
    <p class="note">${escapeHtml(s.intro)}</p>
    <div class="mj-tabs">${tabLink('ahmed', s.tab_ahmed)}${tabLink('all', s.tab_all)}</div>
    <section class="mj-hero" aria-label="${escapeHtml(s.yours)}">
      <span class="mj-hero-k">${escapeHtml(s.yours)}</span>
      <div class="mj-hero-grid">
        ${bigCard(s.on_you, num(mine.open), s.on_you_hint, 'mj-on')}
        ${bigCard(s.overdue, num(mine.overdue_14))}
        ${bigCard(s.rate, `${num(mineRate)}٪`, `${num(mine.closed)}/${num(mine.total)}`)}
        ${bigCard(s.closed_month, num(mine.closed_month))}
      </div>
      <p class="mj-h">${escapeHtml(s.total)}: ${num(mine.total)} · ${escapeHtml(s.avg_age)}: ${mine.avg_open_days == null ? '—' : num(mine.avg_open_days)} ${escapeHtml(s.day)}</p>
    </section>
    <form class="mj-filter" method="get" action="/web/monjaz">
      <input type="hidden" name="tab" value="${escapeHtml(tab)}">
      <label>${escapeHtml(s.project)}<select name="project">${projectOptions}</select></label>
      <button type="submit">${escapeHtml(s.filter)}</button>
    </form>
    ${summary.total === 0 ? `<p class="note">${escapeHtml(s.empty)}</p>` : `
    <div class="mj-table-wrap"><table class="mj">
      <thead><tr><th>${escapeHtml(s.task)}</th><th>${escapeHtml(s.project)}</th><th>${escapeHtml(s.progress)}</th><th>${escapeHtml(s.status)}</th><th>${escapeHtml(s.opened)}</th><th>${escapeHtml(s.age)}</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6" class="note">${escapeHtml(s.no_tasks)}</td></tr>`}</tbody>
    </table></div>`}
    <section>
      <h2>${escapeHtml(s.points)}</h2>
      ${taskBlocks || `<p class="note">${escapeHtml(s.no_points)}</p>`}
    </section>
    <section>
      <h2>${escapeHtml(s.meetings)}</h2>
      ${meetingBlocks || `<p class="note">${escapeHtml(s.no_meetings)}</p>`}
    </section>
    <p class="note">${escapeHtml(s.updated)}: ${escapeHtml(fmtDate(updatedAt, code))}</p>
  </div>`;

  return page({ title: s.title, user, body, active: '/web/monjaz', theme, lang: code });
}

// ---------- أدوات الجلسة ----------

function parseCookies(req) {
  const raw = String(req.headers.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

async function currentUser(req) {
  const session = await readSession(parseCookies(req)[SESSION_COOKIE]);
  if (!session) return null;
  const { rows } = await query(
    "SELECT id, display_name, role, status FROM users WHERE id = $1 AND status = 'active'",
    [session.userId],
  );
  return rows[0] || null;
}

async function csrfToken(userId) {
  const secret = await sessionSecret();
  return crypto.createHmac('sha256', secret).update(`csrf:${userId}`).digest('base64url');
}

function csrfCookie(token) {
  return `rafiq_csrf=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; form-action 'self'; base-uri 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    ...headers,
  });
  res.end(html);
}

function notFound(res) {
  return sendHtml(res, 404, '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>404</title><p style="font-family:system-ui;padding:24px">الصفحة مش موجودة.</p></html>');
}

// ---------- المفتاح ----------

function apiKeyOk(req) {
  const expected = String(process.env.MONJAZ_API_KEY || '').trim();
  if (!expected) return { ok: false, status: 503, error: 'MONJAZ_API_KEY مش متظبط' };
  const given = String(req.headers['x-monjaz-key'] || '').trim();
  if (!given) return { ok: false, status: 401, error: 'missing key' };
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, status: 401, error: 'bad key' };
  return { ok: true };
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  return JSON.parse(raw);
}

// ---------- الراوتس ----------

async function monjazGet(req, res, url) {
  const user = await currentUser(req);
  if (!user) {
    res.writeHead(303, { location: '/login' });
    res.end();
    return;
  }
  // الصفحة دي فيها بيانات شغل — للمالك بس.
  if (user.role !== 'owner') return notFound(res);

  try {
    await ensureTables();
  } catch (err) {
    logger.error('monjaz tables failed', err, { source: 'monjaz' });
    return sendHtml(res, 500, '<!doctype html><meta charset="utf-8"><p style="font-family:system-ui;padding:24px">تعذر تحضير جداول منجز.</p>');
  }

  const tab = url.searchParams.get('tab') === 'all' ? 'all' : 'ahmed';
  const project = text(url.searchParams.get('project'), 120) || '';
  const ownerFilter = tab === 'ahmed' ? 'ahmed' : null;
  const lang = parseCookies(req).rafiq_lang === 'en' ? 'en' : 'ar';
  const theme = parseCookies(req).rafiq_theme === 'dark' ? 'dark' : 'light';

  const [summary, ahmedSummary, projects, tasks, meetings, token] = await Promise.all([
    summaryFor(ownerFilter),
    summaryFor('ahmed'),
    projectsList(),
    listTasks({ ownerFilter, project: project || null, limit: 300 }),
    recentMeetings(5),
    csrfToken(user.id),
  ]);

  const progress = await itemsProgress(tasks.map((task) => task.id));

  const updatedAt = tasks.reduce((latest, task) => {
    const value = task.closed_at || task.opened_at;
    return value && (!latest || String(value) > String(latest)) ? value : latest;
  }, null);

  const html = monjazPage({ user, summary, ahmed: ahmedSummary, projects, tasks, meetings, tab, project, lang, theme, updatedAt: updatedAt || new Date(), progress, csrf: token });
  return sendHtml(res, 200, html, { 'set-cookie': csrfCookie(token) });
}

async function tasksIngest(req, res) {
  const auth = apiKeyOk(req);
  if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.error });
  let payload;
  try {
    payload = await readJson(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'invalid json' });
  }
  const items = Array.isArray(payload) ? payload : (payload.tasks || []);
  if (!Array.isArray(items) || items.length === 0) return sendJson(res, 400, { ok: false, error: 'tasks required' });
  if (items.length > 2000) return sendJson(res, 400, { ok: false, error: 'too many tasks in one snapshot (max 2000)' });
  try {
    await ensureTables();
    const { saved, skipped } = await upsertTasks(items);
    const closed = payload.close_missing === true ? await closeMissing(items.map((item) => item?.id)) : 0;
    const summary = await summaryFor('ahmed');
    logger.info('monjaz task snapshot', { source: 'monjaz', saved, skipped: skipped.length, closed });
    return sendJson(res, 200, { ok: true, saved, skipped, closed_missing: closed, ahmed: summary });
  } catch (err) {
    logger.error('monjaz task ingest failed', err, { source: 'monjaz' });
    return sendJson(res, 500, { ok: false, error: 'ingest failed' });
  }
}

async function meetingsIngest(req, res) {
  const auth = apiKeyOk(req);
  if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.error });
  let payload;
  try {
    payload = await readJson(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'invalid json' });
  }
  const meeting = payload.meeting || payload;
  try {
    await ensureTables();
    const decisions = await upsertMeeting(meeting);
    return sendJson(res, 200, { ok: true, id: text(meeting?.id, 120), decisions });
  } catch (err) {
    logger.error('monjaz meeting ingest failed', err, { source: 'monjaz' });
    return sendJson(res, 400, { ok: false, error: String(err.message || err) });
  }
}

// تعليم نقطة خلصت أو رجوعها (من الصفحة نفسها، للمالك بس).
async function itemTogglePage(req, res) {
  const user = await currentUser(req);
  if (!user) {
    res.writeHead(303, { location: '/login' });
    res.end();
    return;
  }
  if (user.role !== 'owner') return notFound(res);
  const raw = await readBody(req);
  const form = new URLSearchParams(raw);
  const cookie = String(parseCookies(req).rafiq_csrf || '');
  const sent = String(form.get('csrf') || '');
  const a = Buffer.from(cookie);
  const b = Buffer.from(sent);
  if (!cookie || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return sendHtml(res, 403, '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><p style="font-family:system-ui;padding:24px">الطلب مرفوض.</p></html>');
  }
  try {
    await ensureTables();
    await toggleItem(String(form.get('id') || ''), form.get('done') === '1');
  } catch (err) {
    logger.error('monjaz item toggle failed', err, { source: 'monjaz' });
  }
  res.writeHead(303, { location: '/web/monjaz' });
  res.end();
}

// استقبال نقاط تاسك من برّه (نفس مفتاح الـAPI): بيستبدل النقاط أو يضيف عليها.
async function itemsIngest(req, res) {
  const auth = apiKeyOk(req);
  if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.error });
  let payload;
  try {
    payload = await readJson(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'invalid json' });
  }
  const taskId = text(payload.task_id || payload.task || payload.id, 120);
  if (!taskId) return sendJson(res, 400, { ok: false, error: 'task_id required' });
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    return sendJson(res, 400, { ok: false, error: 'items required' });
  }
  if (payload.items.length > 200) return sendJson(res, 400, { ok: false, error: 'too many items (max 200)' });
  try {
    await ensureTables();
    const { rows } = await query('SELECT id FROM monjaz_tasks WHERE id = $1', [taskId]);
    if (!rows.length) return sendJson(res, 404, { ok: false, error: 'task not found', task_id: taskId });
    const saved = await upsertItems(taskId, payload.items, payload.replace !== false);
    await syncTaskStatus(taskId).catch(() => {});
    const progress = (await itemsProgress([taskId])).get(taskId) || { total: 0, done: 0, percent: 0, items: [] };
    logger.info('monjaz items saved', { source: 'monjaz', task_id: taskId, saved });
    return sendJson(res, 200, { ok: true, task_id: taskId, saved, progress });
  } catch (err) {
    logger.error('monjaz items ingest failed', err, { source: 'monjaz' });
    return sendJson(res, 500, { ok: false, error: 'ingest failed' });
  }
}

async function summaryApi(req, res) {
  const auth = apiKeyOk(req);
  if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.error });
  await ensureTables();
  const progress = await itemsProgress();
  return sendJson(res, 200, {
    ok: true,
    all: await summaryFor(null),
    ahmed: await summaryFor('ahmed'),
    projects: await projectsList(),
    progress: Object.fromEntries([...progress].map(([id, entry]) => [id, { total: entry.total, done: entry.done, percent: entry.percent }])),
    meetings: (await recentMeetings(5)).map((m) => ({ id: m.id, title: m.title, occurred_at: m.occurred_at })),
  });
}

// ملخص منجز لصفحة الإدارة: كل تاسك ونسبته.
export async function monjazOverview(limit = 50) {
  await ensureTables();
  const tasks = await listTasks({ limit });
  const progress = await itemsProgress(tasks.map((task) => task.id));
  return tasks.map((task) => {
    const entry = progress.get(task.id) || { total: 0, done: 0, percent: 0 };
    return {
      id: task.id, title: task.title, project: task.project, status: task.status,
      percent: entry.percent, done: entry.done, total: entry.total,
    };
  });
}

export const monjazRoutes = [
  { method: 'GET', path: '/web/monjaz', handler: monjazGet },
  { method: 'POST', path: '/api/monjaz/tasks', handler: tasksIngest },
  { method: 'POST', path: '/api/monjaz/meetings', handler: meetingsIngest },
  { method: 'GET', path: '/api/monjaz/summary', handler: summaryApi },
  { method: 'POST', path: '/api/monjaz/items', handler: itemsIngest },
  { method: 'POST', path: '/web/monjaz/item', handler: itemTogglePage },
];
