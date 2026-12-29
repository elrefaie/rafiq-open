// The code edit loop: the user asks for an edit, we make it on a rafiq/ branch, we open a PR,
// and we tell the owner. There is no automatic merge: the owner presses Merge. The limits are enforced here
// in the code, not in the tool description: allowed files only, one change at a time, and a bounded size.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import { createBranch, latestRun, mergePr, openPr, readFile, writeFile, workingBranch } from './github.js';
import { gateConfigured, runGate } from './selfedit-gate.js';

// The files Rafiq is allowed to edit without asking.
const ALLOWED = [
  /^src\/tools\/[a-z0-9-]+\.js$/,
  /^src\/web\/app\.js$/,
  /^src\/web\/pages\.js$/,
  // Text dictionary: strings only, no logic and no permissions.
  /^src\/web\/i18n\.js$/,
  // Visual identity files: CSS, wordmarks and images. There is no security logic here.
  /^src\/web\/static\/[a-z0-9-]+\.(css|svg)$/,
  /^src\/news\.js$/,
  /^src\/jobs\.js$/,
  /^src\/status\.js$/,
  /^src\/summary(-rolling)?\.js$/,
  /^test\/extra\/[a-z0-9-]+\.mjs$/,
];

// Anything that controls security, permissions or the environment is forbidden outright.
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
  if (!value) return { ok: false, error: 'Empty path.' };
  if (FORBIDDEN.some((re) => re.test(value))) {
    return { ok: false, error: `The file ${value} cannot be edited without the owner approval (security, permissions, settings).` };
  }
  if (!ALLOWED.some((re) => re.test(value))) {
    return { ok: false, error: `The file ${value} is not in the allowed file list.` };
  }
  return { ok: true };
}

// One change at a time: two files is too many, and the line count is bounded.
export function checkChange(files, previous = []) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return { ok: false, error: 'No edit at all.' };
  if (list.length > MAX_FILES) return { ok: false, error: `One change at a time (${MAX_FILES} files is too many).` };
  let lines = 0;
  for (const file of list) {
    const pathCheck = checkPath(file?.path);
    if (!pathCheck.ok) return pathCheck;
    if (typeof file.content !== 'string' || !file.content.trim()) {
      return { ok: false, error: `The content of ${file.path} is empty.` };
    }
    const before = previous.find((row) => row.path === file.path)?.content || '';
    lines += Math.abs(file.content.split('\n').length - before.split('\n').length) + 1;
  }
  if (lines > MAX_LINES) return { ok: false, error: `The edit is large (${lines} lines). The limit is ${MAX_LINES}.` };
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
  if (user?.role !== 'owner') return { ok: false, error: 'Editing code is for the owner only.' };
  if (!config.selfEdit.enabled) {
    return { ok: false, error: 'Editing code from chat is off right now (RF_SELF_EDIT is not set to on).' };
  }

  const list = (Array.isArray(files) ? files : []).map((file) => ({
    path: String(file?.path || '').replace(/^\/+/, ''),
    content: String(file?.content ?? ''),
  }));

  // We read the current version before any write, so an automatic rollback stays possible.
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
    // We record the refusal with its reason so it shows in the improvement log.
    await query(
      `INSERT INTO self_edits (user_id, branch, summary, files, status, reason)
       VALUES ($1, 'rejected', $2, $3, 'rejected', $4)`,
      [user.id, String(summary || '').slice(0, 200), JSON.stringify(list), check.error],
    ).catch(() => {});
    return check;
  }

  const inFlight = await query("SELECT id FROM self_edits WHERE status IN ('pr_open','merged_waiting') LIMIT 1");
  if (inFlight.rows[0]) {
    const busy = 'There is an edit still open. Close it or wait for the owner to merge it first.';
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
      body: `Edit requested from chat.\n\n${list.map((file) => `- ${file.path}`).join('\n')}`,
    });
    await query('UPDATE self_edits SET pr_number = $2, pr_url = $3 WHERE id = $1', [editId, pr.number, pr.html_url]);
    logger.info('self edit PR opened', { source: 'selfedit', id: editId, pr: pr.number });
    return { ok: true, id: editId, branch, pr_number: pr.number, pr_url: pr.html_url, files: list.map((f) => f.path) };
  } catch (err) {
    await query("UPDATE self_edits SET status = 'failed' WHERE id = $1", [editId]);
    logger.error('self edit failed', err, { source: 'selfedit', id: editId });
    return { ok: false, error: `Failed to open the edit: ${String(err.message || err).slice(0, 200)}` };
  }
}

// Merging: the test gate comes first. If the tests did not pass there is no merge and no argument.
// The gate: locally (clone plus tests inside the service) or on GitHub Actions.
// In actions mode we read the latest run on the branch: no run means wait, a failure means refuse.
export async function gateFor(branch) {
  if (config.selfEdit.gateMode !== 'actions') return runGate({ branch });
  const run = await latestRun(branch).catch((err) => ({ found: false, error: String(err.message || err) }));
  if (!run.found) return { ok: false, pending: true, error: 'No test run on this branch yet.' };
  if (run.status !== 'completed') return { ok: false, pending: true, error: 'The tests are still running on GitHub.' };
  if (run.conclusion !== 'success') {
    return { ok: false, error: `The tests failed on GitHub (${run.conclusion}).`, tail: run.url };
  }
  return { ok: true, count: null, url: run.url };
}

// Rollback point: we record the main SHA before any merge. There is no merge without it.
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

// The post-deploy check: app health, the main pages, and no new errors.
// Any one of them failing means this deploy is not sound.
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

// Rollback after a bad deploy: uses the same rollback path as the development loop (branch, test
// gate, merge), and tells the owner the reason once.
async function revertAfterBadDeploy(row, check) {
  const { rows } = await query("SELECT id, display_name, role, chat_id FROM users WHERE role = 'owner' LIMIT 1");
  const owner = rows[0];
  const { revertEdit } = await import('./improve.js');
  const result = await revertEdit({ user: owner, id: row.id, reason: `The post-deploy check failed (${check.why})` }).catch((err) => ({
    ok: false,
    error: String(err?.message || err),
  }));
  if (owner?.chat_id) {
    const { sendText } = await import('./telegram-api.js');
    const line = result.ok
      ? `I reverted improvement #${row.id} because the post-deploy check failed (${check.why}). The rollback is in PR #${result.pr_number}.`
      : `Improvement #${row.id} failed the post-deploy check (${check.why}), and the rollback attempt failed: ${String(result.error || '').slice(0, 120)}`;
    await sendText(owner.chat_id, line).catch(() => {});
  }
  return result;
}

export async function mergeEdit({ user, id }) {
  if (user?.role !== 'owner') return { ok: false, error: 'Merging is for the owner only.' };
  if (!config.selfEdit.enabled) return { ok: false, error: 'Code editing is off right now.' };
  if (!gateConfigured()) {
    return { ok: false, error: 'The test gate is not configured (RF_GATE_DATABASE_URL), so nothing will be merged.' };
  }

  const { rows } = await query(
    "SELECT id, branch, pr_number, status, created_at FROM self_edits WHERE id = $1 AND status = 'pr_open'",
    [Number(id) || 0],
  );
  const edit = rows[0];
  if (!edit) return { ok: false, error: 'No open edit with that id.' };

  const gate = await gateFor(edit.branch);
  if (!gate.ok && gate.pending) {
    // The tests are still running on GitHub: we do not close the edit, we wait for the next cycle.
    // But if a long time passes with no result we close it instead of hanging the whole loop.
    const ageMinutes = (Date.now() - new Date(edit.created_at).getTime()) / 60000;
    if (ageMinutes > config.selfEdit.gateWaitMinutes) {
      await query("UPDATE self_edits SET status = 'failed', reason = $2 WHERE id = $1", [
        edit.id,
        'No test result in a reasonable time',
      ]).catch(() => {});
      return { ok: false, error: `No test result after ${Math.round(ageMinutes)} minutes, so the edit was closed.` };
    }
    return { ok: false, pending: true, error: gate.error };
  }
  if (!gate.ok) {
    // The gate refused: the edit closes as failed instead of staying open and blocking the whole loop.
    await query("UPDATE self_edits SET status = 'failed', reason = $2 WHERE id = $1", [edit.id, 'The tests did not pass']).catch(() => {});
    logger.warn('self edit gate rejected merge', { source: 'selfedit', id: edit.id });
    return {
      ok: false,
      error: 'The tests did not pass, so nothing was merged.',
      gate: { count: gate.count, exitCode: gate.exitCode, ms: gate.ms, tail: gate.tail || gate.error },
    };
  }

  // A rollback point recorded before the merge - without it there is no merge.
  await ensureRollbackColumns();
  let rollbackSha = '';
  try {
    rollbackSha = await mainHeadSha();
  } catch (err) {
    return { ok: false, error: `Cannot record a rollback point before the merge: ${String(err.message || err).slice(0, 120)}` };
  }
  if (!rollbackSha) return { ok: false, error: 'No rollback point is recorded, so there is no merge.' };

  try {
    await mergePr({ number: edit.pr_number });
  } catch (err) {
    return { ok: false, error: `The merge failed at GitHub: ${String(err.message || err).slice(0, 200)}` };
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

// Health check: needs ok and db_ok, and a small uptime means a new deploy rather than an old instance still running.
export async function healthAfterDeploy({ maxUptimeSeconds = 240 } = {}) {
  const res = await fetch(`${config.publicUrl}/health`, { signal: AbortSignal.timeout(20_000) });
  const data = await res.json();
  const fresh = Number(data.uptime_seconds) <= maxUptimeSeconds;
  return { ok: Boolean(data.ok) && Boolean(data.db_ok) && fresh, data, fresh };
}

// Called from the scheduler: it looks for open edits and checks whether they were merged,
// and if merged it confirms the post-deploy health, and if that fails it prepares a rollback branch and PR.
export async function tickSelfEdits(now = new Date()) {
  if (!config.selfEdit.enabled) return { skipped: 'disabled' };
  // The columns are added here too, not only in mergeEdit: the tick reads check_attempts
  // before any merge, so without this line every cycle fails on a fresh database.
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
    // A real post-deploy check: health, the main pages, and no new errors.
    // Not a silent retry: every attempt is recorded, and after 3 attempts we revert the edit.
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
    // Improvements that have a baseline wait for the development loop to measure the state after deploy
    // (and it can revert them). Manual edits are confirmed straight away.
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

