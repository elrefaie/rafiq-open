// لوحة «كل حاجة وصلت لفين»: نفس بيانات منجز (monjaz_tasks + monjaz_items)،
// بس معروضة كحالة: اللي محتاج المالك، اللي واقف، وبعدين كل مشروع بنسبته.
// مفيش أي مصدر بيانات تاني — لو منجز اتملى من الشيت، اللوحة بتتملى معاه.
import { query } from '../db.js';
import { logger } from '../logger.js';
import { escapeHtml } from '../web/pages.js';
import { page } from '../web/app.js';
import { SESSION_COOKIE, readSession } from '../web/auth.js';

const PATH = '/web/board';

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

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; form-action 'self'; base-uri 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });
  res.end(html);
}

function notFound(res) {
  return sendHtml(res, 404, '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>404</title><p style="font-family:system-ui;padding:24px">الصفحة مش موجودة.</p></body></html>');
}

function daysSince(value) {
  if (!value) return null;
  const d = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

async function loadTasks() {
  const { rows: tasks } = await query(
    `SELECT id, title, project, status, owner, owner_key, opened_at, closed_at
       FROM monjaz_tasks
      ORDER BY project, id`,
  );
  if (!tasks.length) return [];
  const { rows: items } = await query(
    `SELECT task_id, title, done, position
       FROM monjaz_items
      WHERE task_id = ANY($1::text[])
      ORDER BY position, id`,
    [tasks.map((task) => task.id)],
  );
  const byTask = new Map();
  for (const item of items) {
    if (!byTask.has(item.task_id)) byTask.set(item.task_id, []);
    byTask.get(item.task_id).push(item);
  }
  return tasks.map((task) => {
    const own = byTask.get(task.id) || [];
    const total = own.length;
    const done = own.filter((item) => item.done).length;
    return {
      id: task.id,
      title: task.title,
      project: task.project || 'شخصي',
      status: task.status,
      ownerKey: task.owner_key || '',
      owner: task.owner || '',
      openedAt: task.opened_at,
      closedAt: task.closed_at,
      total,
      done,
      percent: total ? Math.round((done / total) * 100) : 0,
      openItems: own.filter((item) => !item.done).map((item) => item.title),
      age: daysSince(task.opened_at),
      isOpen: task.status !== 'closed',
    };
  });
}

// التاسك بيعتبر واقف لو لسه مفتوح وعمره ١٤ يوم أو أكتر وفيه نقط ناقصة،
// أو عدّى عليه أسبوع ومفيش ولا نقطة اتقفلت فيه.
function isStalled(task) {
  if (!task.isOpen || task.total === 0 || task.done === task.total) return false;
  if (task.age == null) return false;
  if (task.age >= 14) return true;
  return task.done === 0 && task.age >= 7;
}

function percentOf(tasks) {
  const total = tasks.reduce((sum, task) => sum + task.total, 0);
  const done = tasks.reduce((sum, task) => sum + task.done, 0);
  return { total, done, percent: total ? Math.round((done / total) * 100) : 0 };
}

function bar(percent, tone = '') {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  return `<span class="bd-bar ${tone}"><span style="width:${value}%"></span></span>`;
}

function itemList(task, code) {
  if (!task.openItems.length) {
    return `<p class="bd-done">${escapeHtml(code === 'en' ? 'All points are done.' : 'كل النقط خلصت.')}</p>`;
  }
  const shown = task.openItems.slice(0, 4);
  const rest = task.openItems.length - shown.length;
  return `<ul class="bd-items">${shown
    .map((title) => `<li>${escapeHtml(title)}</li>`)
    .join('')}${rest > 0 ? `<li class="bd-more">${escapeHtml(code === 'en' ? `+${rest} more` : `و${rest} كمان`)}</li>` : ''}</ul>`;
}

function taskCard(task, code) {
  const age = task.age == null ? '' : code === 'en' ? `${task.age}d` : `${task.age} يوم`;
  return `<article class="bd-task">
    <header>
      <h3>${escapeHtml(task.title)}</h3>
      <span class="bd-pct">${escapeHtml(String(task.percent))}٪</span>
    </header>
    ${bar(task.percent)}
    <p class="bd-meta">${escapeHtml(task.project)} · ${escapeHtml(
      code === 'en' ? `${task.done}/${task.total} points` : `${task.done}/${task.total} نقطة`,
    )}${age ? ` · ${escapeHtml(age)}` : ''}</p>
    ${itemList(task, code)}
  </article>`;
}

function section(title, hint, body, tone = '') {
  return `<section class="bd-sec ${tone}">
    <h2>${escapeHtml(title)}</h2>
    ${hint ? `<p class="bd-hint">${escapeHtml(hint)}</p>` : ''}
    ${body}
  </section>`;
}

function boardPage({ user, tasks, code, theme }) {
  const en = code === 'en';
  const open = tasks.filter((task) => task.isOpen);
  const waiting = open
    .filter((task) => task.ownerKey === 'ahmed' && task.openItems.length > 0)
    .sort((a, b) => b.openItems.length - a.openItems.length || a.percent - b.percent);
  const stalled = open
    .filter(isStalled)
    .filter((task) => !waiting.includes(task))
    .sort((a, b) => (b.age || 0) - (a.age || 0));
  const waitingIds = new Set(waiting.map((task) => task.id));
  const stalledIds = new Set(stalled.map((task) => task.id));
  const rest = tasks.filter((task) => !waitingIds.has(task.id) && !stalledIds.has(task.id));

  const projects = new Map();
  for (const task of rest) {
    if (!projects.has(task.project)) projects.set(task.project, []);
    projects.get(task.project).push(task);
  }
  const openPoints = open.reduce((sum, task) => sum + task.openItems.length, 0);
  const overall = percentOf(tasks);

  const hero = `<div class="bd-hero">
    <div class="bd-kpi"><span>${escapeHtml(en ? 'Projects' : 'مشاريع')}</span><b>${escapeHtml(String(new Set(tasks.map((t) => t.project)).size))}</b></div>
    <div class="bd-kpi"><span>${escapeHtml(en ? 'Open tasks' : 'تاسكات مفتوحة')}</span><b>${escapeHtml(String(open.length))}</b></div>
    <div class="bd-kpi"><span>${escapeHtml(en ? 'Open points' : 'نقط مفتوحة')}</span><b>${escapeHtml(String(openPoints))}</b></div>
    <div class="bd-kpi bd-on"><span>${escapeHtml(en ? 'On you' : 'محتاج منك')}</span><b>${escapeHtml(String(waiting.length))}</b></div>
    <div class="bd-kpi"><span>${escapeHtml(en ? 'Done overall' : 'خلص إجمالًا')}</span><b>${escapeHtml(`${overall.percent}٪`)}</b></div>
  </div>`;

  const waitingBody = waiting.length
    ? `<div class="bd-grid">${waiting.map((task) => taskCard(task, code)).join('')}</div>`
    : `<p class="bd-empty">${escapeHtml(en ? 'Nothing is waiting on you right now.' : 'مفيش حاجة مستنياك دلوقتي.')}</p>`;

  const stalledBody = stalled.length
    ? `<div class="bd-grid">${stalled.map((task) => taskCard(task, code)).join('')}</div>`
    : `<p class="bd-empty">${escapeHtml(en ? 'Nothing looks stalled.' : 'مفيش حاجة واقفة.')}</p>`;

  const projectBody = projects.size
    ? [...projects.entries()]
        .map(([project, rows]) => {
          const p = percentOf(rows);
          return `<section class="bd-proj">
            <header>
              <h3>${escapeHtml(project)}</h3>
              <span class="bd-meta">${escapeHtml(
                en ? `${rows.length} tasks · ${p.done}/${p.total} points` : `${rows.length} تاسك · ${p.done}/${p.total} نقطة`,
              )}</span>
              <span class="bd-pct">${escapeHtml(String(p.percent))}٪</span>
            </header>
            ${bar(p.percent)}
            <div class="bd-grid">${rows.map((task) => taskCard(task, code)).join('')}</div>
          </section>`;
        })
        .join('')
    : `<p class="bd-empty">${escapeHtml(en ? 'No other work right now.' : 'مفيش شغل تاني دلوقتي.')}</p>`;

  const body = `<style>
    .bd-wrap { display: flex; flex-direction: column; gap: 14px; }
    .bd-hero { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .bd-kpi { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
    .bd-kpi span { font-size: 12px; opacity: .7; }
    .bd-kpi b { font-size: 24px; font-variant-numeric: tabular-nums; }
    .bd-kpi.bd-on { background: color-mix(in srgb, var(--chat-send, #008069) 14%, transparent); }
    .bd-sec { display: flex; flex-direction: column; gap: 8px; }
    .bd-sec h2 { margin: 6px 0 0; font-size: 18px; }
    .bd-hint { margin: 0; font-size: 12px; opacity: .65; }
    .bd-grid { display: grid; grid-template-columns: 1fr; gap: 10px; }
    .bd-task { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
    .bd-task header, .bd-proj header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .bd-task h3, .bd-proj h3 { margin: 0; font-size: 15px; }
    .bd-pct { font-weight: 700; font-variant-numeric: tabular-nums; }
    .bd-meta { margin: 0; font-size: 12px; opacity: .7; }
    .bd-bar { display: block; height: 8px; border-radius: 999px; background: var(--surface-2, #EEF1F5); overflow: hidden; }
    .bd-bar span { display: block; height: 100%; border-radius: 999px; background: var(--chat-send, #008069); }
    .bd-items { margin: 4px 0 0; padding-inline-start: 18px; font-size: 13px; display: flex; flex-direction: column; gap: 3px; }
    .bd-items li { line-height: 1.5; }
    .bd-more { opacity: .6; list-style: none; margin-inline-start: -18px; }
    .bd-done { margin: 2px 0 0; font-size: 13px; opacity: .6; }
    .bd-proj { border: 1px solid var(--border, #DDE3EA); border-radius: 16px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
    .bd-empty { margin: 0; padding: 12px 14px; border: 1px dashed var(--border, #DDE3EA); border-radius: 14px; font-size: 13px; opacity: .7; }
    @media (min-width: 720px) {
      .bd-hero { grid-template-columns: repeat(5, minmax(0, 1fr)); }
      .bd-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  </style>
  <div class="bd-wrap">
    <h1>${escapeHtml(en ? 'Where things stand' : 'كل حاجة وصلت لفين')}</h1>
    <p class="note">${escapeHtml(
      en
        ? 'Same data as Monjaz: every project, its percent, what is still open, what is waiting on you, and what looks stalled.'
        : 'من نفس بيانات منجز: كل مشروع ونسبته، اللي لسه ناقص، اللي مستني منك، واللي واقف.',
    )}</p>
    ${hero}
    ${section(en ? 'Waiting on you' : 'محتاج منك', en ? 'Open points assigned to you.' : 'نقط مفتوحة باسمك.', waitingBody, 'bd-wait')}
    ${section(en ? 'Stalled or at risk' : 'واقف أو متأخر', en ? 'Open 14+ days with points left, or a week with nothing closed.' : 'مفتوح ١٤ يوم أو أكتر وفيه نقط ناقصة، أو عدّى أسبوع من غير ما نقطة تتقفل.', stalledBody, 'bd-risk')}
    ${section(en ? 'By project' : 'بالمشروع', en ? 'Everything else, grouped.' : 'الباقي، مجموع بالمشروع.', projectBody)}
  </div>`;

  return page({ title: en ? 'Where things stand' : 'كل حاجة وصلت لفين', user, body, active: PATH, theme, lang: code });
}

async function boardGet(req, res) {
  const user = await currentUser(req);
  if (!user) {
    res.writeHead(303, { location: '/login' });
    res.end();
    return;
  }
  // بيانات شغل — للمالك بس.
  if (user.role !== 'owner') return notFound(res);
  const cookies = parseCookies(req);
  const code = cookies.rafiq_lang === 'en' ? 'en' : 'ar';
  const theme = cookies.rafiq_theme === 'dark' ? 'dark' : 'light';
  try {
    const tasks = await loadTasks();
    return sendHtml(res, 200, boardPage({ user, tasks, code, theme }));
  } catch (err) {
    logger.error('board page failed', err, { source: 'board' });
    return sendHtml(res, 500, '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><p style="font-family:system-ui;padding:24px">تعذر تحضير الصفحة.</p></html>');
  }
}

export const boardRoutes = [{ method: 'GET', path: PATH, handler: boardGet }];
