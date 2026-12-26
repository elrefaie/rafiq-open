// حلقة تعديل الكود: المستخدم يطلب تعديل، بنعمله على فرع rafiq/، بنفتح PR،
// وبنبلغ المالك. مفيش دمج تلقائي: المالك هو اللي بيدوس Merge. الحدود مفروضة هنا
// في الكود مش في وصف الأداة: ملفات مسموحة بس، تغيير واحد في المرة، وحجم محدود.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { createBranch, latestRun, mergePr, openPr, readFile, writeFile, workingBranch } from './github.js';
import { gateConfigured, runGate } from './selfedit-gate.js';

// الملفات اللي رفيق مسموح له يعدّلها من غير سؤال.
const ALLOWED = [
  /^src\/tools\/[a-z0-9-]+\.js$/,
  /^src\/web\/app\.js$/,
  /^src\/web\/pages\.js$/,
  // قاموس النصوص: نصوص بس، مفيش أي منطق أو صلاحيات.
  /^src\/web\/i18n\.js$/,
  // ملفات الهوية البصرية: CSS والشعارات والصور. مفيش أي منطق أمان هنا.
  /^src\/web\/static\/[a-z0-9-]+\.(css|svg)$/,
  /^src\/news\.js$/,
  /^src\/jobs\.js$/,
  /^src\/status\.js$/,
  /^src\/summary(-rolling)?\.js$/,
  /^test\/extra\/[a-z0-9-]+\.mjs$/,
];

// أي حاجة بتتحكم في الأمان أو الصلاحيات أو البيئة: ممنوعة تمامًا.
const FORBIDDEN = [
  /^src\/config\.js$/,
  /^src\/web\/auth\.js$/,
  /^src\/routes\//,
  /^src\/users\.js$/,
  /^src\/members\.js$/,
  /^src\/usage\.js$/,
  /^src\/agent\.js$/,
  /^src\/db\.js$/,
  /^db\//,
  /^package(-lock)?\.json$/,
  /^\.github\//,
  /^test\/smoke\.mjs$/,
  /\.env/,
];

export const MAX_FILES = 2;
export const MAX_LINES = 150;

export function checkPath(path) {
  const value = String(path || '').replace(/^\/+/, '');
  if (!value) return { ok: false, error: 'مسار فاضي.' };
  if (FORBIDDEN.some((re) => re.test(value))) {
    return { ok: false, error: `الملف ${value} ممنوع يتعدل من غير موافقة المالك (أمان/صلاحيات/إعدادات).` };
  }
  if (!ALLOWED.some((re) => re.test(value))) {
    return { ok: false, error: `الملف ${value} مش في قايمة الملفات المسموحة.` };
  }
  return { ok: true };
}

// تغيير واحد في المرة: ملفين كتير، وسطور محدودة.
export function checkChange(files, previous = []) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return { ok: false, error: 'مفيش أي تعديل.' };
  if (list.length > MAX_FILES) return { ok: false, error: `تغيير واحد بس في المرة (${MAX_FILES} ملفات كتير).` };
  let lines = 0;
  for (const file of list) {
    const pathCheck = checkPath(file?.path);
    if (!pathCheck.ok) return pathCheck;
    if (typeof file.content !== 'string' || !file.content.trim()) {
      return { ok: false, error: `محتوى ${file.path} فاضي.` };
    }
    const before = previous.find((row) => row.path === file.path)?.content || '';
    lines += Math.abs(file.content.split('\n').length - before.split('\n').length) + 1;
  }
  if (lines > MAX_LINES) return { ok: false, error: `التعديل كبير (${lines} سطر). الحد ${MAX_LINES}.` };
  return { ok: true };
}

export function slugify(value) {
  return String(value || 'edit')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'edit';
}

export async function proposeChange({ user, summary, files }) {
  if (user?.role !== 'owner') return { ok: false, error: 'تعديل الكود للمالك بس.' };
  if (!config.selfEdit.enabled) {
    return { ok: false, error: 'تعديل الكود من الشات مقفول دلوقتي (RF_SELF_EDIT مش متظبط على on).' };
  }

  const list = (Array.isArray(files) ? files : []).map((file) => ({
    path: String(file?.path || '').replace(/^\/+/, ''),
    content: String(file?.content ?? ''),
  }));

  // بنقرا النسخة الحالية قبل أي كتابة، عشان الرجوع التلقائي يبقى ممكن.
  const previous = [];
  for (const file of list) {
    try {
      const current = await readFile(file.path);
      previous.push({ path: file.path, content: current.content });
    } catch {
      previous.push({ path: file.path, content: '' });
    }
  }

  const check = checkChange(list, previous);
  if (!check.ok) {
    // بنسجل الرفض بسببه عشان يظهر في سجل التحسينات.
    await query(
      `INSERT INTO self_edits (user_id, branch, summary, files, status, reason)
       VALUES ($1, 'rejected', $2, $3, 'rejected', $4)`,
      [user.id, String(summary || '').slice(0, 200), JSON.stringify(list), check.error],
    ).catch(() => {});
    return check;
  }

  const inFlight = await query("SELECT id FROM self_edits WHERE status IN ('pr_open','merged_waiting') LIMIT 1");
  if (inFlight.rows[0]) {
    const busy = 'فيه تعديل لسه مفتوح. اقفله أو استنى المالك يدمجه الأول.';
    await query(
      `INSERT INTO self_edits (user_id, branch, summary, files, status, reason)
       VALUES ($1, 'rejected', $2, $3, 'rejected', $4)`,
      [user.id, String(summary || '').slice(0, 200), JSON.stringify(list), busy],
    ).catch(() => {});
    return { ok: false, error: busy };
  }

  const branch = workingBranch(`rafiq/${slugify(summary)}-${Date.now().toString(36)}`);
  const { rows } = await query(
    `INSERT INTO self_edits (user_id, branch, summary, files, status)
     VALUES ($1, $2, $3, $4, 'pr_open') RETURNING id`,
    [user.id, branch, String(summary || '').slice(0, 200), JSON.stringify(list.map((file, i) => ({ ...file, previous: previous[i].content })))],
  );
  const editId = rows[0].id;

  try {
    await createBranch(branch, config.github.baseBranch);
    for (const file of list) {
      await writeFile({
        path: file.path,
        content: file.content,
        message: `self-edit #${editId}: ${summary}`.slice(0, 120),
        branch,
      });
    }
    const pr = await openPr({
      branch,
      title: `self-edit: ${String(summary || '').slice(0, 80)}`,
      body: `تعديل مطلوب من الشات.\n\n${list.map((file) => `- ${file.path}`).join('\n')}`,
    });
    await query('UPDATE self_edits SET pr_number = $2, pr_url = $3 WHERE id = $1', [editId, pr.number, pr.html_url]);
    logger.info('self edit PR opened', { source: 'selfedit', id: editId, pr: pr.number });
    return { ok: true, id: editId, branch, pr_number: pr.number, pr_url: pr.html_url, files: list.map((f) => f.path) };
  } catch (err) {
    await query("UPDATE self_edits SET status = 'failed' WHERE id = $1", [editId]);
    logger.error('self edit failed', err, { source: 'selfedit', id: editId });
    return { ok: false, error: `فشل فتح التعديل: ${String(err.message || err).slice(0, 200)}` };
  }
}

// الدمج: بوابة التست الأول. لو التستات ما نجحتش، مفيش دمج ومفيش جدال.
// البوابة: محليًا (clone + تستات جوه الخدمة) أو على GitHub Actions.
// في وضع actions بنقرا آخر تشغيل على الفرع: مفيش تشغيل = مستني، فشل = رفض.
export async function gateFor(branch) {
  if (config.selfEdit.gateMode !== 'actions') return runGate({ branch });
  const run = await latestRun(branch).catch((err) => ({ found: false, error: String(err.message || err) }));
  if (!run.found) return { ok: false, pending: true, error: 'مفيش تشغيل تستات على الفرع ده لسه.' };
  if (run.status !== 'completed') return { ok: false, pending: true, error: 'التستات لسه شغالة على جيت هاب.' };
  if (run.conclusion !== 'success') {
    return { ok: false, error: `التستات فشلت على جيت هاب (${run.conclusion}).`, tail: run.url };
  }
  return { ok: true, count: null, url: run.url };
}

// نقطة الرجوع: بنسجّل SHA بتاع main قبل أي دمج. مفيش دمج من غيرها.
async function ensureRollbackColumns() {
  await query('ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS rollback_sha text').catch(() => {});
  await query('ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS check_attempts integer NOT NULL DEFAULT 0').catch(() => {});
}

async function mainHeadSha() {
  const res = await fetch(`${config.github.apiUrl}/repos/${config.github.repo}/commits/main`, {
    headers: { authorization: `Bearer ${config.github.token}`, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub commits ${res.status}`);
  const data = await res.json();
  return String(data.sha || '');
}

// الفحص بعد النشر: صحة التطبيق + الصفحات الأساسية + مفيش أخطاء جديدة.
// أي واحدة تفشل معناها «النشر ده مش سليم».
export async function postDeployCheck({ maxUptimeSeconds = 240, errorWindowMinutes = 10 } = {}) {
  const health = await fetch(`${config.publicUrl}/health`, { signal: AbortSignal.timeout(20_000) })
    .then((res) => res.json())
    .catch((err) => ({ ok: false, error: String(err?.message || err) }));
  const uptime = Number(health.uptime_seconds) || 0;
  const fresh = uptime > 0 && uptime <= maxUptimeSeconds;
  const pages = {};
  for (const path of ['/login', '/web']) {
    try {
      const res = await fetch(`${config.publicUrl}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      pages[path] = res.status;
    } catch (err) {
      pages[path] = `err:${String(err?.message || err).slice(0, 40)}`;
    }
  }
  const pageOk = Object.values(pages).every((code) => [200, 301, 302, 303].includes(code));
  const { rows } = await query(
    "SELECT count(*)::int AS n FROM error_log WHERE created_at > now() - ($1 || ' minutes')::interval",
    [String(errorWindowMinutes)],
  ).catch(() => ({ rows: [{ n: 0 }] }));
  const errors = rows[0]?.n || 0;
  const ok = Boolean(health.ok) && Boolean(health.db_ok) && fresh && pageOk && errors === 0;
  const why = !health.ok ? 'health' : !health.db_ok ? 'db' : !fresh ? 'stale-deploy' : !pageOk ? 'pages' : errors ? 'errors' : '';
  return { ok, why, fresh, detail: { health: { ok: Boolean(health.ok), db_ok: Boolean(health.db_ok), uptime }, pages, errors } };
}

// رجوع بعد نشر وحش: بيستخدم نفس مسار الرجوع بتاع حلقة التطوير (فرع + بوابة
// CI + دمج)، وبيبلّغ المالك بالسبب مرة واحدة.
async function revertAfterBadDeploy(row, check) {
  const { rows } = await query("SELECT id, display_name, role, chat_id FROM users WHERE role = 'owner' LIMIT 1");
  const owner = rows[0];
  const { revertEdit } = await import('./improve.js');
  const result = await revertEdit({ user: owner, id: row.id, reason: `فحص ما بعد النشر فشل (${check.why})` }).catch((err) => ({
    ok: false,
    error: String(err?.message || err),
  }));
  if (owner?.chat_id) {
    const { sendText } = await import('./telegram-api.js');
    const line = result.ok
      ? `رجّعت تحسين رقم ${row.id} لأن الفحص بعد النشر فشل (${check.why}). الرجوع في PR #${result.pr_number}.`
      : `تحسين رقم ${row.id} فشل الفحص بعد النشر (${check.why})، ومحاولة الرجوع فشلت: ${String(result.error || '').slice(0, 120)}`;
    await sendText(owner.chat_id, line).catch(() => {});
  }
  return result;
}

export async function mergeEdit({ user, id }) {
  if (user?.role !== 'owner') return { ok: false, error: 'الدمج للمالك بس.' };
  if (!config.selfEdit.enabled) return { ok: false, error: 'تعديل الكود مقفول دلوقتي.' };
  if (!gateConfigured()) {
    return { ok: false, error: 'بوابة التست مش متظبطة (RF_GATE_DATABASE_URL)، فمش هدمج حاجة.' };
  }

  const { rows } = await query(
    "SELECT id, branch, pr_number, status, created_at FROM self_edits WHERE id = $1 AND status = 'pr_open'",
    [Number(id) || 0],
  );
  const edit = rows[0];
  if (!edit) return { ok: false, error: 'مفيش تعديل مفتوح بالرقم ده.' };

  const gate = await gateFor(edit.branch);
  if (!gate.ok && gate.pending) {
    // التستات لسه بتشتغل على جيت هاب: منقفلش التعديل، بنستنى الدورة الجاية.
    // بس لو عدّى وقت طويل من غير أي نتيجة، بنقفله بدل ما نعلّق الحلقة كلها.
    const ageMinutes = (Date.now() - new Date(edit.created_at).getTime()) / 60000;
    if (ageMinutes > config.selfEdit.gateWaitMinutes) {
      await query("UPDATE self_edits SET status = 'failed', reason = $2 WHERE id = $1", [
        edit.id,
        'مفيش نتيجة تستات في وقت معقول',
      ]).catch(() => {});
      return { ok: false, error: `مفيش نتيجة تستات بعد ${Math.round(ageMinutes)} دقيقة، التعديل اتقفل.` };
    }
    return { ok: false, pending: true, error: gate.error };
  }
  if (!gate.ok) {
    // البوابة رفضت: التعديل بيقفل كفاشل، مش يفضل مفتوح ويقفل الحلقة كلها.
    await query("UPDATE self_edits SET status = 'failed', reason = $2 WHERE id = $1", [edit.id, 'التستات مش ناجحة']).catch(() => {});
    logger.warn('self edit gate rejected merge', { source: 'selfedit', id: edit.id });
    return {
      ok: false,
      error: 'التستات مش ناجحة، مفيش دمج.',
      gate: { count: gate.count, exitCode: gate.exitCode, ms: gate.ms, tail: gate.tail || gate.error },
    };
  }

  // نقطة رجوع مسجلة قبل الدمج — من غيرها مفيش دمج.
  await ensureRollbackColumns();
  let rollbackSha = '';
  try {
    rollbackSha = await mainHeadSha();
  } catch (err) {
    return { ok: false, error: `مش قادر أسجّل نقطة رجوع قبل الدمج: ${String(err.message || err).slice(0, 120)}` };
  }
  if (!rollbackSha) return { ok: false, error: 'مفيش نقطة رجوع مسجلة، مفيش دمج.' };

  try {
    await mergePr({ number: edit.pr_number });
  } catch (err) {
    return { ok: false, error: `الدمج فشل عند جيت هاب: ${String(err.message || err).slice(0, 200)}` };
  }
  await query("UPDATE self_edits SET status = 'merged_waiting', rollback_sha = $2 WHERE id = $1", [edit.id, rollbackSha]);
  return { ok: true, id: edit.id, tests: gate.count, ms: gate.ms, branch: edit.branch, pr_number: edit.pr_number };
}

async function prState(prNumber) {
  const res = await fetch(`${config.github.apiUrl}/repos/${config.github.repo}/pulls/${prNumber}`, {
    headers: { authorization: `Bearer ${config.github.token}`, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub PR ${res.status}`);
  return res.json();
}

// فحص الصحة: لازم ok وdb_ok، وuptime صغير يعني نشر جديد مش نسخة قديمة شغالة.
export async function healthAfterDeploy({ maxUptimeSeconds = 240 } = {}) {
  const res = await fetch(`${config.publicUrl}/health`, { signal: AbortSignal.timeout(20_000) });
  const data = await res.json();
  const fresh = Number(data.uptime_seconds) <= maxUptimeSeconds;
  return { ok: Boolean(data.ok) && Boolean(data.db_ok) && fresh, data, fresh };
}

// بيتنادى من السكجولر: بيدور على تعديلات مفتوحة ويشوف اتدمجت ولا لأ،
// ولو اتدمجت بيتأكد من الصحة بعد النشر، ولو وقعت بيجهز فرع رجوع وPR.
export async function tickSelfEdits(now = new Date()) {
  if (!config.selfEdit.enabled) return { skipped: 'disabled' };
  // الأعمدة بتتضاف هنا كمان، مش في mergeEdit بس: التيك بيقرا check_attempts
  // قبل أي دمج، فمن غير السطر ده بيفشل كل دورة على قاعدة بيانات جديدة.
  await ensureRollbackColumns();
  const { rows } = await query(
    "SELECT id, branch, pr_number, pr_url, files, status, baseline, check_attempts FROM self_edits WHERE status IN ('pr_open','merged_waiting') ORDER BY id LIMIT 3",
  );
  const done = [];
  for (const row of rows) {
    if (!row.pr_number) continue;
    let pr;
    try {
      pr = await prState(row.pr_number);
    } catch (err) {
      logger.warn('self edit pr check failed', err, { source: 'selfedit', id: row.id });
      continue;
    }
    if (pr.state === 'closed' && !pr.merged) {
      await query("UPDATE self_edits SET status = 'closed' WHERE id = $1", [row.id]);
      done.push({ id: row.id, status: 'closed' });
      continue;
    }
    if (!pr.merged) continue;

    await query("UPDATE self_edits SET status = 'merged_waiting' WHERE id = $1", [row.id]);
    // فحص حقيقي بعد النشر: صحة + الصفحات الأساسية + مفيش أخطاء جديدة.
    // مش إعادة محاولة صامتة: كل محاولة بتتسجل، وبعد ٣ محاولات بنرجّع التعديل.
    const check = await postDeployCheck().catch((err) => ({ ok: false, why: 'check-error', detail: { error: String(err?.message || err) } }));
    if (!check.ok) {
      const attempts = Number(row.check_attempts || 0) + 1;
      await query('UPDATE self_edits SET check_attempts = $2 WHERE id = $1', [row.id, attempts]).catch(() => {});
      logger.warn('self edit post-deploy check failed', { source: 'selfedit', id: row.id, why: check.why, attempts });
      if (attempts >= 3) {
        const undone = await revertAfterBadDeploy(row, check);
        done.push({ id: row.id, status: undone.ok ? 'reverted' : 'revert_failed', why: check.why });
      }
      continue;
    }
    await query('UPDATE self_edits SET check_attempts = 0 WHERE id = $1', [row.id]).catch(() => {});
    // التحسينات اللي ليها خط أساس بتستنى حلقة التطوير تقيس الحالة بعد النشر
    // (وتقدر ترجّعها). التعديلات اليدوية بتتأكد على طول.
    if (row.baseline) {
      await query("UPDATE self_edits SET status = 'deployed', deploy_started_at = now() WHERE id = $1", [row.id]);
      done.push({ id: row.id, status: 'deployed' });
      continue;
    }
    await query("UPDATE self_edits SET status = 'verified', verified_at = now() WHERE id = $1", [row.id]);
    done.push({ id: row.id, status: 'verified' });
  }
  return done.length ? { checked: done } : { skipped: 'nothing merged' };
}

