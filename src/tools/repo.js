// أداة المستودع: قراءة وكتابة على فرع، وPR، ومتابعة التستات.
// كل الكتابة على فرع rafiq/… والفرع الأساسي مقفول في الكود.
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
    return { ok: false, error: 'جيت هاب مش متوصل. محتاج RF_GITHUB_TOKEN و RF_GITHUB_REPO.' };
  }

  const action = String(args.action || '').trim();
  try {
    return await runAction(action, args);
  } catch (err) {
    // أخطاء متوقعة (فرع ممنوع، ملف مش موجود، رفض من جيت هاب) بترجع نص مفهوم
    // بدل "خطأ داخلي" عشان الموديل يعرف يصلح نفسه.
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
        error: 'action لازم تكون واحدة من: list، read، branch، write، pr، status، logs',
        repo: config.github.repo,
      };
  }
}
