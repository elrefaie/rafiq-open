// The tracker tool in the chat: it reads each task's progress and updates its points from natural language
// like "we finished the login screen background and still need a test on an external server".
// The percentage is computed from the points themselves (done / total) - no number is typed by hand.
import { query } from '../db.js';

const TZ = 'Africa/Cairo';

let ready = false;

async function ensure() {
  if (ready) return;
  await query(`
    CREATE TABLE IF NOT EXISTS monjaz_tasks (
      id text PRIMARY KEY, title text NOT NULL, project text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'open', owner text NOT NULL DEFAULT '', owner_key text NOT NULL DEFAULT '',
      opened_at date, closed_at date, source text NOT NULL DEFAULT 'snapshot',
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS monjaz_items (
      id text PRIMARY KEY, task_id text NOT NULL REFERENCES monjaz_tasks(id) ON DELETE CASCADE,
      title text NOT NULL, done boolean NOT NULL DEFAULT false, position integer NOT NULL DEFAULT 0,
      source text NOT NULL DEFAULT 'manual', updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  ready = true;
}

// Simple normalization: drop diacritics, then strip punctuation and collapse spaces,
// so matching works however the title is written.
function norm(value) {
  return String(value || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function similarity(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.9;
  const xs = new Set(x.split(' ').filter(Boolean));
  const ys = new Set(y.split(' ').filter(Boolean));
  let common = 0;
  for (const word of xs) if (ys.has(word)) common += 1;
  return common / Math.max(xs.size, ys.size);
}

function bestMatch(list, wanted, keys, threshold) {
  let best = null;
  let score = 0;
  for (const row of list) {
    for (const key of keys) {
      const value = similarity(wanted, row[key]);
      if (value > score) {
        score = value;
        best = row;
      }
    }
  }
  return score >= threshold ? { row: best, score } : null;
}

async function loadTasks() {
  const { rows } = await query(
    `SELECT id, title, project, status FROM monjaz_tasks ORDER BY (status = 'open') DESC, title ASC`,
  );
  return rows;
}

async function loadItems(taskIds) {
  const { rows } = await query(
    `SELECT id, task_id, title, done, position FROM monjaz_items
      WHERE task_id = ANY($1::text[]) ORDER BY task_id, position, id`,
    [taskIds],
  );
  return rows;
}

function progressOf(items) {
  const total = items.length;
  const done = items.filter((item) => item.done).length;
  return { total, done, percent: total ? Math.round((done / total) * 100) : 0 };
}

function summaryLine(task, items) {
  const p = progressOf(items);
  return `${task.title} - ${p.percent}% (${p.done}/${p.total})`;
}

// A task closes on its own when every point in it is done, and reopens if a point is reopened.
// Without this the "closed" and "closed this month" stats on the page stay zero forever, and no button
// in the interface closes a task.
export async function syncTaskStatus(taskId) {
  if (!taskId) return null;
  const { rows } = await query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE done)::int AS done
       FROM monjaz_items WHERE task_id = $1`,
    [taskId],
  );
  const total = rows[0]?.total || 0;
  const done = rows[0]?.done || 0;
  if (total > 0 && done === total) {
    await query(
      `UPDATE monjaz_tasks
          SET status = 'closed',
              closed_at = COALESCE(closed_at, (now() AT TIME ZONE $2)::date),
              updated_at = now()
        WHERE id = $1 AND status <> 'closed'`,
      [taskId, TZ],
    );
    return 'closed';
  }
  await query(
    "UPDATE monjaz_tasks SET status = 'open', closed_at = NULL, updated_at = now() WHERE id = $1 AND status = 'closed'",
    [taskId],
  );
  return 'open';
}

export async function monjazTool(args, user) {
  await ensure();
  const action = String(args?.action || 'list').toLowerCase();
  const tasks = await loadTasks();
  if (!tasks.length) return { ok: false, error: 'There are no tasks in the tracker yet.' };
  const items = await loadItems(tasks.map((task) => task.id));
  const byTask = new Map(tasks.map((task) => [task.id, []]));
  for (const item of items) byTask.get(item.task_id)?.push(item);

  if (action === 'list') {
    const wanted = String(args?.task || '').trim();
    const list = wanted
      ? [bestMatch(tasks, wanted, ['title', 'project'], 0.4)?.row].filter(Boolean)
      : tasks;
    return {
      ok: true,
      tasks: list.map((task) => {
        const own = byTask.get(task.id) || [];
        const p = progressOf(own);
        return {
          id: task.id,
          title: task.title,
          project: task.project,
          status: task.status,
          percent: p.percent,
          done: p.done,
          total: p.total,
          open_items: own.filter((item) => !item.done).map((item) => item.title),
        };
      }),
      message: list.length ? 'Here is where the tasks stand.' : 'There is no task with that name.',
    };
  }

  if (action === 'update') {
    const wantedTask = String(args?.task || '').trim();
    const incoming = Array.isArray(args?.items) ? args.items : [];
    if (!incoming.length) return { ok: false, error: 'The points that changed are needed (title + done).' };
    const task = wantedTask ? bestMatch(tasks, wantedTask, ['title', 'project'], 0.4) : { row: tasks[0] };
    if (!task?.row) {
      return { ok: false, error: `There is no task called "${wantedTask}". Tasks: ${tasks.map((t) => t.title).join(', ')}` };
    }
    const own = byTask.get(task.row.id) || [];
    const updated = [];
    const added = [];
    const missing = [];
    let position = own.reduce((max, item) => Math.max(max, Number(item.position) || 0), -1);
    for (const raw of incoming) {
      const title = String(raw?.title || '').trim();
      if (!title) continue;
      const done = raw?.done === true;
      const hit = bestMatch(own, title, ['title'], 0.55);
      if (hit) {
        await query('UPDATE monjaz_items SET done = $2, updated_at = now() WHERE id = $1', [hit.row.id, done]);
        hit.row.done = done;
        updated.push({ title: hit.row.title, done });
        continue;
      }
      if (args?.add === false) {
        missing.push(title);
        continue;
      }
      position += 1;
      const id = 'i' + (Date.now().toString(36) + position.toString(36) + Math.random().toString(36).slice(2, 6));
      await query(
        `INSERT INTO monjaz_items (id, task_id, title, done, position, source, updated_at)
         VALUES ($1,$2,$3,$4,$5,'chat',now())`,
        [id, task.row.id, title, done, position],
      );
      own.push({ id, task_id: task.row.id, title, done, position });
      added.push({ title, done });
    }
    const status = await syncTaskStatus(task.row.id);
    const p = progressOf(own);
    return {
      ok: true,
      status,
      task: task.row.title,
      task_id: task.row.id,
      percent: p.percent,
      done: p.done,
      total: p.total,
      updated,
      added,
      missing,
      message: `${summaryLine(task.row, own)}${updated.length ? ` - ${updated.length} points updated` : ''}${added.length ? ` - ${added.length} new points added` : ''}${missing.length ? ` - not found: ${missing.join(', ')}` : ''}.`,
    };
  }

  return { ok: false, error: 'action must be list or update.' };
}
