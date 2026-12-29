// The repository tool: read and write on a branch, open a PR, and follow the tests.
// All writing goes to a rafiq/... branch, and the base branch is closed in code.
import { config } from '../config.js';
import {
  createBranch,
  jobLogs,
  latestRun,
  listFiles,
  openPr,
  readFile,
  ready,
  writeFile,
} from '../github.js';

export async function repoTool(args = {}) {
  if (!ready()) {
    return { ok: false, error: 'GitHub is not connected. RF_GITHUB_TOKEN and RF_GITHUB_REPO are needed.' };
  }

  const action = String(args.action || '').trim();
  try {
    return await runAction(action, args);
  } catch (err) {
    // Expected errors (blocked branch, missing file, a GitHub refusal) come back as readable text
    // instead of "internal error", so the model can fix itself.
    return { ok: false, action, error: err.message };
  }
}

async function runAction(action, args) {
  switch (action) {
    case 'list':
      return { ok: true, action, files: await listFiles(args.path || '') };
    case 'read': {
      const file = await readFile(args.path, args.ref || null);
      return { ok: true, action, ...file };
    }
    case 'branch':
      return { ok: true, action, ...(await createBranch(args.branch, args.from)) };
    case 'write': {
      const result = await writeFile({
        path: args.path,
        content: args.content,
        message: args.message,
        branch: args.branch,
      });
      return { ok: true, action, ...result };
    }
    case 'pr':
      return { ok: true, action, ...(await openPr({ branch: args.branch, title: args.title, body: args.body })) };
    case 'status':
      return { ok: true, action, ...(await latestRun(args.branch)) };
    case 'logs':
      return { ok: true, action, ...(await jobLogs(args.run_id)) };
    default:
      return {
        ok: false,
        error: 'action must be one of: list, read, branch, write, pr, status, logs',
        repo: config.github.repo,
      };
  }
}
