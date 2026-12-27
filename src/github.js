// GitHub on one repository only. The hard rule: no writing to the base branch.
// All of Rafiq's work happens on a branch starting with rafiq/ and then a PR, and the account
// owner does the merging. That is enforced in the code itself, not by wording in the tool description.
import { config } from './config.js';

const BRANCH_PREFIX = 'rafiq/';

export function ready() {
  return Boolean(config.github.token && config.github.repo);
}

function repoPath(suffix = '') {
  return `/repos/${config.github.repo}${suffix}`;
}

async function gh(path, { method = 'GET', body, raw = false } = {}) {
  const res = await fetch(`${config.github.apiUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${config.github.token}`,
      accept: raw ? 'application/vnd.github+json' : 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'rafiq-bot',
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text).message || message;
    } catch {
      // The text as it is
    }
    throw new Error(`GitHub ${res.status}: ${message}`);
  }
  if (raw) return text;
  return text ? JSON.parse(text) : {};
}

// The work branch must be a new rafiq/ branch, and it cannot be the base branch.
export function workingBranch(name) {
  const branch = String(name || '').trim();
  if (!branch) throw new Error('A branch name is needed.');
  if (branch === config.github.baseBranch) {
    throw new Error('Writing to the base branch is not allowed. Work happens on a rafiq/ branch and then a PR.');
  }
  if (!branch.startsWith(BRANCH_PREFIX)) {
    throw new Error(`The branch name must start with ${BRANCH_PREFIX}`);
  }
  return branch;
}

export async function listFiles(path = '') {
  const entries = await gh(repoPath(`/contents/${path.replace(/^\//, '')}`));
  return (Array.isArray(entries) ? entries : []).map((e) => ({
    name: e.name,
    type: e.type,
    size: e.size,
    path: e.path,
  }));
}

export async function readFile(path, ref) {
  const data = await gh(repoPath(`/contents/${String(path).replace(/^\//, '')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`));
  if (data.encoding !== 'base64') throw new Error('The file is not text or is too large.');
  return { path: data.path, sha: data.sha, content: Buffer.from(data.content, 'base64').toString('utf8') };
}

async function headSha(branch) {
  const ref = await gh(repoPath(`/git/ref/heads/${encodeURIComponent(branch)}`));
  return ref.object?.sha;
}

export async function createBranch(name, from) {
  const branch = workingBranch(name);
  const base = from || config.github.baseBranch;
  const sha = await headSha(base);
  if (!sha) throw new Error(`Branch ${base} not found`);
  await gh(repoPath('/git/refs'), {
    method: 'POST',
    body: { ref: `refs/heads/${branch}`, sha },
  });
  return { branch, from: base, sha };
}

export async function writeFile({ path, content, message, branch }) {
  const target = workingBranch(branch);
  const file = String(path).replace(/^\//, '');
  let sha;
  try {
    const existing = await gh(repoPath(`/contents/${file}?ref=${encodeURIComponent(target)}`));
    sha = existing.sha;
  } catch (err) {
    if (!/404/.test(String(err.message))) throw err; // a new file
  }
  const result = await gh(repoPath(`/contents/${file}`), {
    method: 'PUT',
    body: {
      message: message || `rafiq: update ${file}`,
      content: Buffer.from(String(content), 'utf8').toString('base64'),
      branch: target,
      ...(sha ? { sha } : {}),
    },
  });
  return { branch: target, path: file, commit: result.commit?.sha || null };
}

export async function openPr({ branch, title, body }) {
  const head = workingBranch(branch);
  const pr = await gh(repoPath('/pulls'), {
    method: 'POST',
    body: { head, base: config.github.baseBranch, title: title || 'Rafiq: changes', body: body || '' },
  });
  return { number: pr.number, url: pr.html_url, branch: head };
}

// The last Actions run on a branch: did it pass.
// Merging: called only after the test gate, and it does not write to the base branch directly -
// it merges the PR itself.
export async function mergePr({ number, method = 'squash' }) {
  return gh(repoPath(`/pulls/${number}/merge`), {
    method: 'PUT',
    body: { merge_method: method },
  });
}

export async function latestRun(branch) {
  const data = await gh(repoPath(`/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`));
  const run = data.workflow_runs?.[0];
  if (!run) return { found: false };
  return {
    found: true,
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    name: run.name,
    url: run.html_url,
  };
}

// The log of the last job in the run, plain text (GitHub returns it as text).
export async function jobLogs(runId) {
  const jobs = await gh(repoPath(`/actions/runs/${runId}/jobs`));
  const job = jobs.jobs?.[0];
  if (!job) return { found: false };
  const log = await gh(repoPath(`/actions/jobs/${job.id}/logs`), { raw: true });
  const text = String(log || '');
  return {
    found: true,
    job: job.name,
    conclusion: job.conclusion,
    log: text.length > 8000 ? `${text.slice(-8000)}` : text,
  };
}
