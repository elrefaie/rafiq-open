// The continuous development loop: Rafiq picks one small improvement, makes it on a rafiq/ branch,
// runs the test gate, merges only if the tests passed, and then moves on to the next one.
// Before merging it records a baseline (24 hours of errors plus the share of messages left unanswered), and after
// the deploy it compares; if the state got worse it reverts the improvement automatically and carries on.
//
// The ideas are not a fixed list that repeats: there is a backlog that grows from real evidence in the data
// (failed tools, repeated questions), every idea carries its evidence and an impact score, and the loop
// takes the highest impact. When there is no new evidence it returns empty instead of repeating the old.
//
// One change at a time, and the dangerous files (security, sessions, settings, money, packages)
// are forbidden in selfedit.js itself, not here. The model writes a small patch (find and replace)
// and the code checks it appears exactly once before creating any branch.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';
import { readFile } from './github.js';
import { collectSources } from './idea-sources.js';
import { checkPath, mergeEdit, proposeChange } from './selfedit.js';
import { dayKey, partsInTz } from './time.js';
import { healthAfterDeploy } from './selfedit.js';

// Starter ideas: each one a small, specific improvement in an allowed file. They go into the backlog
// once as low-impact ideas, and once done they are closed and do not come back.
export const IDEAS = [
  {
    key: 'chat-placeholder',
    title: 'The chat input placeholder should say what can be typed',
    path: 'src/web/i18n.js',
    instruction:
      'Improve the chat_placeholder value: it must tell the user they can type anything (a reminder, a note, a question, an expense) in one short line. Do not change any other key.',
  },
  {
    key: 'chat-empty',
    title: 'The empty chat state should explain what Rafiq does',
    path: 'src/web/i18n.js',
    instruction:
      'Improve chat_empty: one short sentence saying they can start with any request, with a single example (a reminder for tomorrow morning, or an expense from today). Do not change any other key.',
  },
  {
    key: 'notes-empty',
    title: 'The empty notes state should give an example',
    path: 'src/web/i18n.js',
    instruction:
      'Improve notes_empty: a short sentence with an example of a useful note (a supplier list, or a project idea). Do not change any other key.',
  },
  {
    key: 'reminders-empty',
    title: 'The empty reminders state should give a clear example',
    path: 'src/web/i18n.js',
    instruction:
      'Improve reminders_empty: a short sentence with a timed reminder example (remind me tomorrow at 8am to call the supplier). Do not change any other key.',
  },
  {
    key: 'thread-gap',
    title: 'More space between chat bubbles on mobile',
    path: 'src/web/static/rafiq.css',
    instruction:
      'Increase the gap between chat bubbles a little on mobile only (inside @media (max-width: 40rem)) so reading is easier: add a .thread { gap: var(--s-4); } rule in the mobile block. Do not change anything else.',
  },
  {
    key: 'focus-ring',
    title: 'A clear focus ring on form controls',
    path: 'src/web/static/rafiq.css',
    instruction:
      'Improve the focus ring on buttons: add a button:focus-visible rule with a visible brand-colored ring (outline: 3px solid var(--brand-400); outline-offset: 2px) so keyboard users can see where they are. Do not change anything else.',
  },
];

// Tool name -> the file its code lives in. An idea from a failed tool must go
// to the right file, and when a tool is unknown here we leave it alone (we do not guess a path).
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

// The ideas go in order. When they run out it wraps to the first, and failures are recorded in self_edits.
export async function nextIdea() {
  const raw = Number(await setting(CURSOR_KEY));
  const index = Number.isFinite(raw) && raw >= 0 ? raw % IDEAS.length : 0;
  return { index, idea: IDEAS[index] };
}

async function advanceCursor(index) {
  await setSetting(CURSOR_KEY, (index + 1) % IDEAS.length);
}

// ---------- The backlog: ideas backed by evidence ----------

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
    evidence: 'starter idea (not from the data)',
    score: 1,
    status: 'pending',
    created_at: new Date().toISOString(),
  }));
}

// The responsible file path from the stack: we take the first frame that is not infrastructure, because db.js
// is the one that throws and the file above it holds the real mistake.
const STACK_SKIP = new Set(['src/db.js', 'src/logger.js', 'src/index.js']);

export function errorPathFromStack(stack) {
  const text = String(stack || '');
  const found = [...text.matchAll(/\/(?:[\w.-]+\/)*src\/([\w.\/-]+?\.js)/g)].map((m) => `src/${m[1]}`);
  return found.find((path) => !STACK_SKIP.has(path)) || null;
}

// Extracting ideas from the evidence in the database. Every idea comes with the number of occurrences
// and a sample message, so whoever reads it knows why it exists.
export async function mineEvidence(now = new Date()) {
  const ideas = [];

  // 1) Failed tools: the error itself is recorded in the tool message.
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
      if (Number(row.fails) < 2) continue; // once could be a coincidence
      const sample = String(row.sample || '').slice(0, 160);
      ideas.push({
        key: `tool-fail:${row.tool_name}`,
        title: `The ${row.tool_name} tool failed ${row.fails} times`,
        path,
        instruction: `The ${row.tool_name} tool in the file ${path} failed ${row.fails} times in the last 14 days. Improve how it handles failure: a clearer message to the user that explains the real cause and says what to do, instead of a generic one. This is the error that actually came through: ${sample}. Change only the failure message and path, not the success logic.`,
        evidence: `Failed ${row.fails} times in the last 14 days. Example: ${sample}`,
        score: 10 * Number(row.fails),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: tool evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // 2) Repeated questions: the same question in a similar form more than twice.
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
        title: `The user asked the same question ${row.times} times`,
        path: 'src/web/i18n.js',
        instruction: `The user repeated a question close to this ${row.times} times in the last two weeks: "${String(row.q).slice(0, 60)}". Improve a help string or an empty state in the translation dictionary so it answers the question or points to the right way, so they do not need to ask again. Change one string only.`,
        evidence: `Repeated ${row.times} times: "${String(row.q).slice(0, 60)}"`,
        score: 5 * Number(row.times),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: repeat evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // 3) Repeated errors in the log: the strongest evidence we have. An error that really repeated in
  // production scores highest, and its path is read from the stack itself.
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
      // A path outside the allowed files means the idea cannot be carried out, so we do not add it.
      if (!checkPath(path).ok) continue;
      const message = String(row.message || '').slice(0, 160);
      ideas.push({
        key: `error:${message.slice(0, 40)}`,
        title: `Repeated error: ${message.slice(0, 60)} (${row.times} times)`,
        path,
        instruction: `This error repeated ${row.times} times in the last 7 days in production: "${message}". Fix the real cause in ${path} so the error stops repeating, and if the problem is execution order or a missing query, fix it in the same file. Change nothing outside this file, and touch neither security nor settings.`,
        evidence: `${row.times} times in the last 7 days, the last one ${row.last_at}. Source: ${row.source || 'unknown'}`,
        score: 15 * Number(row.times),
        status: 'pending',
        created_at: now.toISOString(),
      });
    }
  } catch (err) {
    logger.warn('improve: error evidence failed', { source: 'improve.mine', error: String(err.message || err).slice(0, 120) });
  }

  // 4) External sources: YouTube and tech news, at most 3 ideas a day.
  try {
    const external = await mineSourceIdeas(now);
    for (const idea of external) ideas.push(idea);
  } catch (err) {
    logger.warn('improve: external ideas failed', { source: 'improve.sources', error: String(err?.message || err).slice(0, 120) });
  }

  return ideas;
}

// ---------- Ideas from external sources (YouTube, news) ----------

const SOURCE_DAY_KEY = 'idea_source_day';
const SOURCE_STATS_KEY = 'idea_source_stats';
export const IDEAS_PER_DAY = 3;
const MODEL_CANDIDATES = 10;

function parseIdeaJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model did not return JSON.');
  return JSON.parse(raw.slice(start, end + 1));
}

// One item becomes one idea. If the item does not concern the owner or Rafiq it returns null, and there is no idea
// without a source link and a date - that is a condition, not an option.
async function ideaFromItem(item, now) {
  const answer = await llm.complete({
    system: `You turn one item (a video or a news story) into a single idea that matters to the owner: someone running small projects, working with Oracle APEX, ERP and e-invoicing, and Next.js/Node projects, who is building Rafiq, a Telegram bot, for himself. The item does not have to be in his exact field - it may be a project idea, a new AI tool, something practical on Windows or mobile, content and creator work, or productivity.
Strict rules:
- You must give a specific reason why this matters to the owner (not "useful for developers" and not general talk). A general reason means {"relevant": false}.
- Judge: is there a practical application within a week? Does it earn or save money?
- Never invent an idea that is not in the item.
Return JSON only in this shape:
{"relevant": true, "why": "a specific reason in one line", "practical_week": true, "money": false, "title": "a short title", "instruction": "the idea in two sentences, specific and actionable", "path": "a file path in Rafiq when the improvement is in code, otherwise empty", "kind": "code" or "proposal"}`,
    messages: [
      {
        role: 'user',
        content: `Source: ${item.source_name}\nDate: ${item.published_at}\nTitle: ${item.title}\nSummary: ${item.summary}\nLink: ${item.link}`,
      },
    ],
  });
  const data = parseIdeaJson(answer?.text);
  if (!data || data.relevant !== true) return null;
  const why = String(data.why || '').trim().slice(0, 200);
  // A general reason is refused: it must say specifically why it matters to the owner.
  if (why.length < 12) return null;
  if (/useful for developers|interesting for developers|nice to have/i.test(why)) return null;
  const title = String(data.title || '').trim().slice(0, 140);
  const instruction = String(data.instruction || '').trim().slice(0, 600);
  if (!title || !instruction) return null;
  let kind = data.kind === 'proposal' ? 'proposal' : 'code';
  let filePath = String(data.path || '').trim();
  // If the path is not one of the allowed files, the idea becomes a proposal for the owner, not an automatic change.
  if (kind === 'code') {
    const check = filePath ? checkPath(filePath) : { ok: false, error: 'no path' };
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

// A daily stage: it gathers the items, filters them by keyword, asks the model about the first 10 only,
// and admits at most 3 ideas a day. The rest is stored in the stats without turning into work.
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

// Choosing the idea: the highest impact in the backlog. We pull the evidence every time (not only
// when the backlog empties) because an idea from the data outranks a starter idea, and must
// come first. With no new evidence and no waiting idea we return empty - the loop stays quiet
// instead of repeating the old.
// The paths where a change succeeded in the last week. The loop used to circle the same
// interface strings (4 changes in one day) because the starter ideas all live in one file.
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
  // An idea that failed (the model, or text that is not there): it gets one more attempt after a delay,
  // instead of closing for good and leaving the backlog empty and the loop silent.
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

  // A path where a change succeeded in the last week is not repeated: the loop should rather wait
  // for new evidence (a repeated error or question) instead of editing the same text file again.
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

// A text patch: the old text must appear exactly once, and the change must be small.
export function applyPatch(content, patch) {
  const find = String(patch?.find ?? '');
  const replace = String(patch?.replace ?? '');
  if (!find.trim()) return { ok: false, error: 'The old text is empty.' };
  if (find === replace) return { ok: false, error: 'There is no real change.' };
  const first = content.indexOf(find);
  if (first < 0) return { ok: false, error: 'The old text is not in the file.' };
  if (content.indexOf(find, first + 1) >= 0) return { ok: false, error: 'The old text appears more than once.' };
  return { ok: true, content: content.slice(0, first) + replace + content.slice(first + find.length) };
}

const PATCH_SYSTEM = `You are improving a small web interface called Rafiq. You get a whole file and one requested improvement.
Return JSON only, with no explanation and no code fences, in exactly this shape:
{"summary": "one line describing the improvement", "find": "text that exists verbatim in the file", "replace": "the new text"}
Strict rules:
- "find" must be cut verbatim from the file you are given, short (one or two lines), and not repeated.
- "replace" must keep the same shape (same brackets, commas and quotes) so the file stays valid.
- Change one thing only. Do not touch any other part.
- Write plain, natural English.`;

function parsePatch(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model did not return JSON.');
  const data = JSON.parse(raw.slice(start, end + 1));
  return {
    summary: String(data.summary || '').slice(0, 200),
    find: String(data.find ?? ''),
    replace: String(data.replace ?? ''),
  };
}

async function askModelForPatch(idea, content, retryNote = '') {
  const note = retryNote
    ? `\n\nA previous attempt found no valid patch: ${retryNote}\nNote: "find" must be copied verbatim from the file text above, one or two lines, and not repeated, and "replace" must keep the same shape.`
    : '';
  const answer = await llm.complete({
    system: PATCH_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `Requested improvement: ${idea.instruction}\n\nThe file ${idea.path}:\n${content}${note}`,
      },
    ],
  });
  return parsePatch(answer?.text);
}

// ---------- The baseline and the automatic rollback ----------

// Measuring the state before merging: the errors of the last 24 hours, and the share of messages left unanswered.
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

// After the deploy: the same measurement over the time since the deploy.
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

// The decision: do we revert the improvement? A pure function so it can be tested with numbers.
export function shouldRevert(baseline, after) {
  if (!baseline || !after) return { revert: false, why: 'no-baseline' };
  const baseErrors = Number(baseline.errors24h) || 0;
  const errors = Number(after.errorsSinceDeploy) || 0;
  const hours = Math.max(0.05, Number(after.hoursSinceDeploy) || 0.25);
  // The expected count from the same baseline rate over the same period, with a minimum of 3 errors so ordinary
  // noise does not trigger a rollback. If the baseline already has errors, the increase must be clear.
  const expected = (baseErrors / 24) * hours;
  if (errors >= Math.max(3, expected * 3 + 2)) {
    return { revert: true, why: 'errors', expected, errors };
  }
  const baseRate = Number(baseline.failureRate) || 0;
  const rate = Number(after.failureRate) || 0;
  // The failed-reply share: needs a reasonable sample (5 messages) and a clear gap (20 points).
  if ((Number(after.userMsgs) || 0) >= 5 && rate > baseRate + 0.2) {
    return { revert: true, why: 'replies', baseRate, rate };
  }
  return { revert: false, why: 'ok', expected, errors };
}

// ---------- The cycle ----------

export async function openEdit() {
  const { rows } = await query(
    `SELECT id, branch, status, created_at FROM self_edits
      WHERE status IN ('pr_open','merged_waiting','deployed','reverting') ORDER BY id DESC LIMIT 1`,
  );
  return rows[0] || null;
}

// The last attempt: if it succeeded, the next cycle comes after the usual interval. If it failed (tests or
// model), we wait a little and try again with another idea instead of losing 6 hours.
async function lastCycle() {
  const { rows } = await query(
    "SELECT created_at, status FROM self_edits WHERE branch LIKE 'rafiq/%' ORDER BY id DESC LIMIT 1",
  );
  const row = rows[0];
  if (!row) return null;
  const failed = ['failed', 'rejected', 'closed'].includes(row.status);
  return { at: new Date(row.created_at), gapMinutes: failed ? config.improve.retryMinutes : config.improve.intervalHours * 60 };
}

// A full cycle: idea -> patch -> branch and PR -> gate -> merge. Any step that fails is recorded and stops it.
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
    // A change that has an open PR: we try to merge it again after the interval instead of closing
    // the loop. The gate decides, and if it refuses again it closes as failed.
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

  // The idea comes from the backlog with its evidence, not from a fixed order.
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
    await markIdea(idea.key, 'failed', `I cannot read ${idea.path}`);
    return { ok: false, error: `I cannot read ${idea.path}: ${String(err.message || err).slice(0, 120)}`, idea: idea.key };
  }

  // At most two attempts: if the model returned bad JSON or text that is not in the file, we tell it
  // the mistake and try once more, instead of burning the idea on the first bad answer.
  let patch = null;
  let applied = { ok: false, error: 'No attempt yet.' };
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      patch = await ask(idea, file.content, lastError);
    } catch (err) {
      lastError = `The model did not return a valid change: ${String(err.message || err).slice(0, 140)}`;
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
  // If the gate is still waiting for the GitHub test result, the idea stays open:
  // the next cycle tries to merge again instead of counting it as failed while it is still being tested.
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

// ---------- Rollback ----------

// Restores the improvement files to what they were, on a new branch, through the same gate.
export async function revertEdit({ user, id, reason = '', propose = proposeChange, merge = mergeEdit } = {}) {
  const { rows } = await query(
    "SELECT id, branch, summary, files, status, baseline FROM self_edits WHERE id = $1",
    [Number(id) || 0],
  );
  const edit = rows[0];
  if (!edit) return { ok: false, error: 'No improvement with that id.' };
  if (!['merged_waiting', 'deployed', 'verified', 'reverting'].includes(edit.status)) {
    return { ok: false, error: `That improvement is ${edit.status}, so there is nothing to revert.` };
  }
  const files = Array.isArray(edit.files) ? edit.files : [];
  const restore = files
    .filter((file) => typeof file.previous === 'string' && file.path)
    .map((file) => ({ path: file.path, content: file.previous }));
  if (!restore.length) return { ok: false, error: 'No saved earlier version for that improvement.' };

  await query("UPDATE self_edits SET status = 'reverting' WHERE id = $1", [edit.id]);
  const result = await propose({
    user,
    summary: `Revert improvement #${edit.id}: ${String(edit.summary || '').slice(0, 80)}`,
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
    [edit.id, String(reason || 'the state got worse after the merge').slice(0, 200)],
  );
  logger.warn('improve: reverted', { source: 'improve', id: edit.id, revert_pr: result.pr_number, reason });
  return { ok: true, id: result.id, branch: result.branch, pr_number: result.pr_number, tests: merged.tests, reverted: edit.id };
}

// ---------- Called from the scheduler ----------

// It looks for improvements that merged and still need confirming: once the deploy finishes we measure
// the state, and if it got worse than the baseline we revert automatically.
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
      if (!health.ok) continue; // the deploy is not finished yet
      await query("UPDATE self_edits SET status = 'deployed', deploy_started_at = now() WHERE id = $1", [row.id]);
      done.push({ id: row.id, status: 'deployed' });
      continue;
    }
    const deployAt = row.deploy_started_at ? new Date(row.deploy_started_at) : new Date(now.getTime() - 3600000);
    if (now.getTime() - deployAt.getTime() < config.improve.observeMinutes * 60 * 1000) continue;
    const after = await afterDeployMetrics(deployAt, now);
    const verdict = shouldRevert(row.baseline, after);
    if (verdict.revert) {
      const undone = await revert({ user: await ownerForLoop(), id: row.id, reason: `the state got worse after the merge (${verdict.why})` });
      done.push({ id: row.id, status: undone.ok ? 'reverted' : 'revert_failed', error: undone.error });
      continue;
    }
    await query("UPDATE self_edits SET status = 'verified', verified_at = now() WHERE id = $1", [row.id]);
    done.push({ id: row.id, status: 'verified' });
  }
  return done.length ? { checked: done } : { skipped: 'nothing to check' };
}

// Called from the scheduler on every tick: if no improvement is running and the time has passed, it starts a cycle.
// All the conditions (one change at a time, the interval, an open change existing) live inside runCycle itself.
export async function tickCycle(now = new Date()) {
  if (!config.improve.enabled) return { skipped: 'disabled' };
  if (!config.selfEdit.enabled) return { skipped: 'self_edit_off' };
  const owner = await ownerForLoop();
  if (!owner) return { skipped: 'no-owner' };
  return runCycle({ user: owner, now });
}

// chat_id and timezone must be in the SELECT: without them the daily summary
// returned "no-owner-chat" quietly on every tick, and the summary was never sent.
export async function ownerForLoop() {
  const { rows } = await query(
    "SELECT id, display_name, role, chat_id, timezone FROM users WHERE role = 'owner' LIMIT 1",
  );
  return rows[0] || null;
}

// ---------- One daily summary ----------

// The daily summary on the free plan: the server sleeps when it is not used, and the
// summary hour (21:00 Cairo time) passed while it was asleep, so the summary was lost.
// The decision here is computed in Cairo time, not server time, and if a day passed with no summary
// it is sent as soon as the app wakes (a catch-up) instead of being lost.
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
  const lines = ['**Rafiq today**'];
  if (merged.length) {
    lines.push(`Merged ${merged.length} improvements:`);
    for (const row of merged.slice(0, 5)) lines.push(`- ${row.summary} (#${row.id})`);
  }
  if (reverted.length) {
    lines.push(`Reverted ${reverted.length} improvements because the state got worse:`);
    for (const row of reverted.slice(0, 3)) lines.push(`- ${row.summary} (#${row.id})`);
  }
  if (rejected.length) lines.push(`Tried ${rejected.length} changes and the tests refused them.`);
  // The backlog state: the user learns that ideas are waiting or that the loop stopped
  // because there is no new evidence, instead of thinking it runs when it is stopped.
  const backlog = await readBacklog();
  const pending = backlog.filter((item) => item.status === 'pending').length;
  lines.push(pending ? `${pending} ideas are left in the list.` : 'No new ideas with evidence - I need to look somewhere else.');
  // Proposals that change Rafiq behaviour or touch its data: one line each,
  // and they do not run until the owner approves.
  const proposals = backlog.filter((item) => item.status === 'proposal');
  if (proposals.length) {
    lines.push(`I have ${proposals.length} proposals waiting for your approval:`);
    for (const item of proposals.slice(0, 3)) lines.push(`- ${item.title} (${item.source_name || 'source'})`);
  }
  try {
    const stats = JSON.parse((await setting(SOURCE_STATS_KEY)) || '{}');
    if (stats.day === day) {
      lines.push(`Sources today: ${stats.scanned || 0} items, ${stats.matched || 0} passed the filter, ${stats.added || 0} entered the list.`);
    }
  } catch {
    // The source stats are not essential; if they break the summary still goes out.
  }
  if (!owner?.chat_id) return { skipped: 'no-owner-chat' };
  const { sendText } = await import('./telegram-api.js');
  await sendText(owner.chat_id, lines.join('\n'));
  await setSetting('improve_digest_day', day);
  return { sent: lines.length };
}