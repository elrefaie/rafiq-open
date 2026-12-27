// The tool set. Every tool has a clear schema for the model.
import { logger } from '../logger.js';
import { setReminder } from './reminders.js';
import { notesTool } from './notes.js';
import { monjazTool } from './monjaz.js';
import { summaryTool } from './summary.js';
import { videoTool } from './video.js';
import { codeTool, supportedLanguages } from './code.js';
import { repoTool } from './repo.js';
import { expenseTool } from './expenses.js';
import { settingsTool } from './settings.js';
import { manageTool } from './manage.js';
import { membersTool } from './members.js';
import { voiceTool } from './voice.js';
import { sendFileTool } from './files.js';
import { mergeEdit, proposeChange } from '../selfedit.js';
import { readLink } from './links.js';
import { webRequest } from './web-request.js';
import { vaultFill, vaultList, vaultSave, vaultUsageLog } from './vault.js';
import { whoIsTool } from './people.js';
import { formatSearch, webSearch } from './search.js';
import { forgetFact, listFacts, rememberFact } from '../facts.js';
import { imageTool } from './images.js';
import { editPhotoTool, cloudflareReady as imageEditReady } from './image-edit.js';
import { ready as githubReady } from '../github.js';
import { configuredProviders } from '../video/index.js';
import { checkQuota, recordUsage } from '../usage.js';
import { changesTool } from './changes.js';

const definitions = [
  {
    name: 'make_image',
    description: 'Generates a new image from a text description and sends it to the user on Telegram. This is generation from words only. If the user wants to edit a photo they sent, use the edit_photo tool, not this one.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'a detailed description of the image' },
        width: { type: 'integer', description: 'width in pixels (256-1536)' },
        height: { type: 'integer', description: 'height in pixels (256-1536)' },
        caption: { type: 'string', description: 'a short caption sent with the image' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'edit_photo',
    description:
      'Edits a photo the user sent earlier (within the last half hour) as described: clothes, background, lighting, style, without changing who the person is. It takes the last photo as a reference and returns the edited image in the chat. Use it when they say "edit my photo", "change the clothes" or "make it night" and they have sent a photo. If it returns an error, tell them plainly that you cannot edit this photo.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'a detailed description of the edit wanted, keeping the person appearance' },
        caption: { type: 'string', description: 'a short caption sent with the image' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'send_file',
    description:
      'Sends a file to the user on Telegram as a document. Allowed: pdf, docx, xlsx, csv, txt, md, json, png, jpg, zip - up to 45 MB. Put the text content in content when the file is text, or pass the path of a file inside the temporary files folder.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'the file name with its extension, for example notes.md' },
        content: { type: 'string', description: 'the file content when it is text (txt/md/csv/json)' },
        path: { type: 'string', description: 'the path of a file inside the temporary files folder' },
      },
      required: ['name'],
    },
  },
  {
    name: 'send_voice',
    description:
      'Sends a voice note read from text. Use it when the user says "send me a voice note" or "say that in your voice", or when the reply would work better heard than read.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'the text to be spoken, up to 1200 characters' },
      },
      required: ['text'],
    },
  },
  {
    name: 'self_edit',
    description:
      'Owner only: edits Rafiq own code. The edit goes up on a branch and opens a PR for review, and nothing merges by itself. Send the full file content after the edit. Only certain files are allowed (tools, web pages, news, jobs, status, summaries), and any security, settings or permissions file is forbidden.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['propose', 'merge'],
          description: 'propose (default) opens a PR with an edit, merge merges an open edit once the tests pass',
        },
        id: { type: 'integer', description: 'the open edit id (for a merge)' },
        summary: { type: 'string', description: 'a short description of the edit' },
        files: {
          type: 'array',
          description: 'one file or at most two, each with its path and full content after the edit',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'the file path from the repo root, for example src/tools/notes.js' },
              content: { type: 'string', description: 'the full file content after the edit' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['summary', 'files'],
    },
  },
  {
    name: 'members',
    description:
      'Owner only: lists the members and their usage today, suspends or restores a member, and removes a member after a confirmation. Use it when the owner asks about the members or wants to suspend someone.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'usage', 'errors', 'suspend', 'activate', 'remove'],
          description: 'list for the members, usage for today usage, errors for the latest errors, suspend to suspend, activate to restore, remove to remove (sends a confirm button)',
        },
        id: { type: 'integer', description: 'the member id from the list' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage',
    description:
      'Lists, edits and cancels the reminders and notes of the user talking to you only. Use it when they say "show me my reminders and notes", "edit this reminder" or "delete this note". Cancelling and deleting send a confirm button before anything runs, so do not say it was deleted before they tap it.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'edit', 'cancel'],
          description: 'list to show, edit to change, cancel to cancel or delete (sends a confirm button)',
        },
        kind: {
          type: 'string',
          enum: ['reminder', 'note', 'all'],
          description: 'the kind: reminder or note, and all to show only',
        },
        id: { type: 'integer', description: 'the reminder or note id from the list' },
        text: { type: 'string', description: 'the new reminder text' },
        title: { type: 'string', description: 'the new note title' },
        body: { type: 'string', description: 'the new note body' },
        when: { type: 'string', description: 'the new reminder time in natural language (tomorrow 9am, for example)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'remember_fact',
    description:
      'Stores a lasting fact about the user (their work, their schedule, their preferences, important names) so it stays with you in every conversation. Use it when they say "remember that ..." or say something about themselves worth remembering.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['remember', 'forget', 'list'], description: 'remember to store, forget to drop, list to show what is stored' },
        fact: { type: 'string', description: 'the fact in one clear sentence, for example: work starts at 9am' },
      },
      required: ['action'],
    },
  },
  {
    name: 'my_tasks',
    description:
      'Your owner commitments from recorded meetings: lists what is still open (action=list) or closes a finished commitment (action=done with an id). Use it when they ask "what is on me?", "my tasks" or "I finished that".',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list or done' },
        id: { type: 'integer', description: 'the commitment id to close' },
      },
      required: ['action'],
    },
  },
  {
    name: 'web_search',
    description:
      'A real web search returning fresh results with links and snippets. Use it for any question about something current (prices, news, companies, jobs, releases) instead of guessing.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'the search words' },
        max_results: { type: 'integer', description: 'how many results (1-8, default 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_link',
    description:
      'Reads any link (article, product page, listing, terms) and returns the page text so you can summarise it or pull numbers and conditions out of it. Use it when the user sends a link or says "read this link".',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'the full link, for example https://example.com/page' },
      },
      required: ['url'],
    },
  },
  {
    name: 'web_request',
    description:
      'A direct HTTP request from the Rafiq server (GET, or POST with a form) that keeps cookies per site. Use it for protected portals that need a sign-in: post a username and password to the sign-in form, then open the inner page on the same session. It returns the status code, the page title and the final URL after redirects, plus forms: the form and its input fields by name (a password with no value) so the POST is correct. If you send a form with no method, the tool treats it as a sign-in: it reads the form and follows the POST to the page action on the same session (with the hidden fields and checksum) and returns the final action in chain. For manual control, send submit_form:false.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'the full http or https URL' },
        method: { type: 'string', description: 'GET (default) or POST' },
        form: { type: 'object', description: 'the form fields for a POST, for example {"username":"admin","password":"..."}' },
        submit_form: { type: 'boolean', description: 'if true: the tool reads the form on the page and follows the POST straight through on the same session (the hidden fields and the page own checksum). Use it for a sign-in.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'who_is',
    description:
      'People knowledge - this is your only source for anything about a person. Before any reply that names someone you must call it first, and never say you do not know or answer from memory without calling it. It returns who someone is, how they relate to your owner, their personality, the last contact, and how to deal with them. Use it for any question about a person (who is X, what is their story, how do I reach them, call X). If it returns more than one match, ask which one and list the matches - do not pick one yourself. If it returns found:false, say you do not know them and do not invent anything.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'the person name (full or partial) or their phone number' },
      },
      required: ['name'],
    },
  },
  {
    name: 'vault_save',
    description:
      'Stores a password in the encrypted Rafiq vault. Use it when your owner types a password in the chat or says "save the password". The password is encrypted and never comes back in any reply. Then answer your owner in one line: "Saved, it will not be shown again."',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'the site or domain, for example example.com' },
        username: { type: 'string', description: 'the username' },
        password: { type: 'string', description: 'the password itself' },
        notes: { type: 'string', description: 'optional notes' },
      },
      required: ['site', 'password'],
    },
  },
  {
    name: 'vault_list',
    description:
      'Lists the vault entries without passwords: site, username and last use. Use it when they ask what you have saved.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'vault_fill',
    description:
      'Opens a site saved in the vault and fills the username and password into the sign-in form directly, without the password appearing in any reply. Use it instead of asking your owner for the password.',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'the saved site, for example example.com' },
        url: { type: 'string', description: 'the sign-in page URL when it differs from https://<site>' },
        extra: { type: 'object', description: 'extra fields sent with the form (such as company)' },
      },
      required: ['site'],
    },
  },
  {
    name: 'vault_usage',
    description: 'The vault usage log: site, time, success or failure.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'how many rows, 20 by default' } },
    },
  },
  {
    name: 'settings',
    description:
      'Changes the user preferences: the interface language (ar/en) or the theme (light/dark). Use it when they ask for Arabic, for dark mode, or for an English interface.',
    parameters: {
      type: 'object',
      properties: {
        lang: { type: 'string', enum: ['ar', 'en'], description: 'the site interface language' },
        theme: { type: 'string', enum: ['light', 'dark'], description: 'the site theme' },
      },
    },
  },
  {
    name: 'log_expense',
    description:
      'Records the user expense (for example "spent 250 on fuel"). It sends a confirm button before saving, so nothing is saved without their approval. If the user sends a photo of a receipt, an invoice or a transfer screenshot: pull the amount, the date, the shop or payee and the category out of the image and use the tool, putting the shop name in note and the date in spent_at. If they send a voice note or words instead of digits ("one two three" = 123, "a hundred and fifty" = 150), convert them to numbers first. If the message holds several expenses, call the tool once for each. If the category is unclear use "other" - Rafiq asks what kind of expense it is afterwards. For the monthly report use action=report.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['log', 'report'], description: 'log to record, report for the monthly report' },
        amount: { type: 'number', description: 'the amount, for example 250' },
        category: {
          type: 'string',
          description: 'the category: fuel, transport, food, bills, maintenance, shopping, health, education, entertainment, work, transfers, other',
        },
        note: { type: 'string', description: 'a small detail, for example: car fuel' },
        month: { type: 'string', description: 'for the report: the month as YYYY-MM, and the current month when it is missing' },
        spent_at: { type: 'string', description: 'the expense date as YYYY-MM-DD when known (from a receipt photo, for example), otherwise leave it empty' },
      },
    },
  },
  {
    name: 'set_reminder',
    description:
      'Records a reminder and sends a message on Telegram at the set time. Use it for any request with "remind me" or an appointment.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'the reminder text as it will be sent, for example: call Sam' },
        when: {
          type: 'string',
          description:
            'the time in natural language or ISO, for example: "in 10 minutes", "tomorrow at 9am", "2026-12-17T09:00"',
        },
        minutes_from_now: {
          type: 'integer',
          description: 'an alternative to the time: minutes from now (use it when the time is relative and clear).',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'automations', description: 'Sets up a recurring automation: a message sent by itself every day or every week at a fixed time in the user timezone. Use it when they say "every morning send me this" or "every Friday remind me of that".', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['create', 'create_prompt', 'list', 'delete'], description: 'create to set one up, list to show, delete to remove' }, title: { type: 'string', description: 'a short name for the automation' }, message: { type: 'string', description: 'the text sent at the set time' }, every: { type: 'string', enum: ['daily', 'weekly'], description: 'every day or every week' }, at_time: { type: 'string', description: 'the time in 24-hour form, such as 08:00 or 20:30' }, weekday: { type: 'integer', description: 'the weekday when weekly: 0=Sunday and 6=Saturday' }, trigger: { type: 'string', enum: ['time', 'expense'], description: 'time for the schedule, expense when an expense is recorded' }, keyword: { type: 'string', description: 'the word that fires the automation when the user writes it in a message' }, id: { type: 'integer', description: 'the automation id to delete' } }, required: ['action'] }, }, { name: 'notes',
    description: 'Saves a new note or searches the older notes.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'search'], description: 'save to store, search to look' },
        title: { type: 'string', description: 'a short note title (for save)' },
        body: { type: 'string', description: 'the note body (for save)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'keywords to search by later' },
        query: { type: 'string', description: 'the search word or phrase (for search)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'monjaz',
    description:
      'Done: the work tasks the owner tracks, the checkpoints of each task and how far it has got. Use it when they say "we finished this and that is left" or ask "where are we on that task". The percentage is worked out from the checkpoints.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'update'], description: 'list shows the state and the percentages, update changes a task checkpoints' },
        task: { type: 'string', description: 'the task or project name, for example website or archive' },
        items: {
          type: 'array',
          description: 'the checkpoints that changed. done=true is finished, done=false is still missing.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'the checkpoint text as the user said it' },
              done: { type: 'boolean', description: 'finished or not' },
            },
            required: ['title', 'done'],
          },
        },
        add: { type: 'boolean', description: 'when false, do not add a checkpoint that does not exist and say it was not found. The default adds it.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'make_video',
    description:
      'Makes a short video from a description and returns it in the chat. provider=fablun: a realistic scene from the description, 5 seconds, 480p (or an image as the first frame). provider=json2video: builds a video from text as captions, 3 to 60 seconds, full-hd, but it does not generate scenes. provider=siliconflow: a scene from a description, 5 to 15 seconds, 768p, but personal use only: their terms forbid commercial use, so do not suggest it for a video that will be published on a channel or monetised. Use it when they ask for a video or a moving scene.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['make', 'status'],
          description: 'make starts a new video, status follows an older job by id',
        },
        prompt: {
          type: 'string',
          description: 'the scene description (English gives a better result on Fablun), or the text shown in the video.',
        },
        provider: {
          type: 'string',
          enum: ['fablun', 'json2video', 'siliconflow'],
          description: 'empty means Fablun when it is configured, then JSON2Video, then SiliconFlow.',
        },
        seconds: {
          type: 'integer',
          description: 'the duration in seconds. Fablun: 5, 10 or 12. SiliconFlow: 5 to 15. JSON2Video: up to 60.',
        },
        image_url: {
          type: 'string',
          description: 'a public image link to start the video from (Fablun and SiliconFlow).',
        },
        id: { type: 'string', description: 'the job id to follow the render (with action=status).' },
      },
      required: [],
    },
  },
  {
    name: 'run_code',
    description: `Runs code in an isolated environment outside the server and returns what it printed. Use it when you need to confirm the code really runs instead of guessing. Languages: ${supportedLanguages().join(', ')}. There is no network inside the environment, and no files survive the run.`,
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', description: 'python, javascript, typescript, java, c, cpp, go, ruby, php, bash' },
        code: { type: 'string', description: 'the complete code, with no commentary around it' },
        stdin: { type: 'string', description: 'the program input when it needs one' },
      },
      required: ['language', 'code'],
    },
  },
  {
    name: 'repo',
    description:
      'Works on one GitHub repository: list and read to read files, branch to create a new branch from the base, write to write a file on the branch, pr to open a pull request, status and logs to follow the tests. Writing to the base branch is forbidden - all work goes on a rafiq/ branch and then a PR, which the repository owner merges.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'read', 'branch', 'write', 'pr', 'status', 'logs'],
        },
        path: { type: 'string', description: 'the file or folder path inside the repository' },
        ref: { type: 'string', description: 'a branch or commit to read from' },
        branch: { type: 'string', description: 'the work branch name, which must start with rafiq/' },
        from: { type: 'string', description: 'the branch to start from (the base by default)' },
        content: { type: 'string', description: 'the full file content (write)' },
        message: { type: 'string', description: 'the commit message' },
        title: { type: 'string', description: 'the PR title' },
        body: { type: 'string', description: 'the PR body' },
        run_id: { type: 'integer', description: 'the run id (logs)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'my_changes',
    description: 'The log of the real changes Rafiq made to itself: the latest improvements merged and deployed, with their dates. Use it when someone asks what it has improved about itself.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'how many changes (1 to 12, 6 by default)' } },
    },
  },
  {
    name: 'daily_summary',
    description: 'Builds a summary of the day: the conversation, notes and reminders that happened today.',
    parameters: { type: 'object', properties: {} },
  },
];

// Tools that spend a paid balance or carry more risk: owner only.
// Any other member sees the other tools only, and if they try to call
// one of these by name they get a refusal.
const OWNER_ONLY = new Set(['monjaz', 'make_image', 'web_search', 'make_video', 'run_code', 'repo', 'members', 'self_edit', 'my_changes', 'web_request', 'vault_save', 'vault_list', 'vault_fill', 'vault_usage', 'who_is']);

export const toolDefinitions = definitions;

// A tool that is not configured (no key) is not offered to the model at all, instead of failing when it is used.
const NEEDS_SETUP = {
  make_video: () => configuredProviders().length > 0,
  repo: () => githubReady(),
  edit_photo: () => imageEditReady(),
};

export function toolDefinitionsFor(user) {
  const isOwner = user?.role === 'owner';
  return definitions.filter((tool) => {
    if (!isOwner && OWNER_ONLY.has(tool.name)) return false;
    const check = NEEDS_SETUP[tool.name];
    return check ? check() : true;
  });
}

export function canUseTool(name, user) {
  return user?.role === 'owner' || !OWNER_ONLY.has(name);
}

// Every tool spends from a particular provider, and every provider has a daily quota per user.
const TOOL_QUOTA = {
  web_search: 'searches',
  make_image: 'images',
  make_video: 'videos',
};

export async function runTool(name, args, ctx) { const guard = await import('../automation-context.js'); if (guard.isAutomation() && !guard.automationToolAllowed(name, args)) return { ok: false, error: 'A scheduled run is read only: that tool is not allowed inside an automation.' };
  if (!canUseTool(name, ctx)) {
    return { ok: false, error: 'That tool is not available on your account.' };
  }
  const quotaKind = TOOL_QUOTA[name];
  if (quotaKind) {
    const quota = await checkQuota(ctx, quotaKind, ctx?.timezone);
    if (!quota.allowed) return { ok: false, error: quota.message };
    await recordUsage(ctx.id, quotaKind, ctx?.timezone);
  }
  try {
    switch (name) {
      case 'set_reminder':
        return await setReminder(args || {}, ctx);
      case 'monjaz': return await monjazTool(args || {}, ctx); case 'automations': return await automationsTool(args || {}, ctx); case 'notes':
        return await notesTool(args || {}, ctx);
      case 'my_changes':
        return changesTool(args, ctx);
      case 'daily_summary':
        return await summaryTool(args || {}, ctx);
      case 'make_video':
        return await videoTool(args || {}, ctx);
      case 'run_code':
        return await codeTool(args || {}, ctx);
      case 'repo':
        return await repoTool(args || {}, ctx);
      case 'settings':
        return await settingsTool(args || {}, ctx);
      case 'log_expense':
        return await expenseTool(args || {}, ctx);
      case 'manage':
        return await manageTool(args || {}, ctx);
      case 'send_voice':
        return await voiceTool(args || {}, ctx);
      case 'send_file':
        return await sendFileTool(args || {}, ctx);
      case 'members':
        return await membersTool(args || {}, ctx);
      case 'self_edit': {
        if (String(args?.action || 'propose') === 'merge') {
          const merged = await mergeEdit({ user: ctx, id: args?.id });
          if (!merged.ok) return merged;
          return {
            ...merged,
            text: `The tests passed (${merged.tests} tests in ${Math.round((merged.ms || 0) / 1000)} seconds) and I merged PR #${merged.pr_number}. I will wait for the deploy and check /health.`,
          };
        }
        const result = await proposeChange({ user: ctx, summary: args?.summary, files: args?.files });
        if (!result.ok) return result;
        return {
          ...result,
          text: `I prepared the edit on branch ${result.branch} and opened PR #${result.pr_number}${result.pr_url ? `: ${result.pr_url}` : ''}\nFiles: ${result.files.join(', ')}\nIt needs the owner approval on GitHub, and after the merge I will confirm the service came back healthy.`,
        };
      }
      case 'read_link':
        return await readLink(args?.url || '');
      case 'web_request': return await webRequest(args || {}, ctx);
      case 'vault_save': return await vaultSave(args || {}, ctx);
      case 'vault_list': return await vaultList(args || {}, ctx);
      case 'vault_fill': return await vaultFill(args || {}, ctx);
      case 'vault_usage': return await vaultUsageLog(args || {}, ctx);
      case 'who_is': return await whoIsTool(args || {}, ctx);
      case 'make_image':
        return await imageTool(args || {}, ctx);
      case 'edit_photo':
        return await editPhotoTool(args || {}, ctx);
      case 'remember_fact': {
        const action = String(args?.action || 'remember').toLowerCase();
        if (action === 'list') {
          const rows = await listFacts(ctx.id);
          return { ok: true, count: rows.length, text: rows.length ? rows.map((r) => `- ${r.fact}`).join('\n') : 'No facts stored yet.' };
        }
        if (action === 'forget') {
          const removed = await forgetFact(ctx.id, args?.fact);
          return removed
            ? { ok: true, removed, text: 'Removed it from my memory.' }
            : { ok: false, error: 'I do not have that fact.' };
        }
        const saved = await rememberFact(ctx.id, args?.fact);
        if (!saved.ok) return saved;
        return {
          ...saved,
          text: saved.updated ? `Updated the fact: ${saved.fact}` : `Saved it: ${saved.fact}`,
        };
      }
      case 'my_tasks': {
        const { listOpenTasks, completeTask } = await import('../tasks.js');
        const action = String(args?.action || 'list').toLowerCase();
        if (action === 'done') {
          const ok = await completeTask(ctx.id, args?.id);
          return ok
            ? { ok: true, text: `Closed commitment #${args?.id}.` }
            : { ok: false, error: 'No open commitment with that id.' };
        }
        const rows = await listOpenTasks(ctx.id);
        if (!rows.length) return { ok: true, count: 0, text: 'You have no open commitments from meetings right now.' };
        return {
          ok: true,
          count: rows.length,
          tasks: rows,
          text: rows
            .map((r) => `#${r.id} ${r.text}${r.due_text ? ` (due: ${r.due_text})` : ''}${r.meeting_title ? ` - from "${r.meeting_title}"` : ''}`)
            .join('\n'),
        };
      }
      case 'web_search': {
        const found = await webSearch({ query: args?.query, maxResults: args?.max_results });
        if (!found.ok) return found;
        return { ...found, text: formatSearch(found) };
      }
      default:
        return { ok: false, error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    logger.error('tool execution failed', err, { source: 'tools.runTool', tool: name });
    return { ok: false, error: 'An internal error happened while running the tool.' };
  }
}
// Automation: the user says "every day at 8 send me this" and Rafiq records it and runs it on time.
async function automationsTool(args = {}, ctx) {
    const { createAutomation, listAutomations, deleteAutomation, describeAutomation } = await import('../automations.js');
    const action = String(args.action || '').toLowerCase();
    if (action === 'create_prompt') { const made = await (await import('../automations.js')).createPromptAutomation(ctx.id, { title: args.title, prompt: args.message, every: args.every, atTime: args.at_time, weekday: args.weekday }); return made.ok ? { ok: true, message: `Done, I set up ${made.summary}` } : { ok: false, error: made.error }; } if (action === 'create') {
          if (String(args.trigger || '').toLowerCase() === 'expense') { const ex = await (await import('../automation-expense.js')).createExpenseAutomation(ctx.id, { title: args.title, message: args.message }); if (!ex.ok) return { ok: false, error: ex.error }; return { ok: true, message: `Done, I set up ${ex.summary}`, automation: ex.automation }; }  if (String(args.keyword || '').trim()) { const kw = await (await import('../automation-keyword.js')).createKeywordAutomation(ctx.id, { title: args.title, message: args.message, keyword: args.keyword }); if (!kw.ok) return { ok: false, error: kw.error }; return { ok: true, message: `Done, I set up ${kw.summary}`, automation: kw.automation }; }  const result = await createAutomation(ctx.id, {
                  title: args.title,
                  message: args.message,
                  every: args.every,
                  atTime: args.at_time,
                  weekday: args.weekday,
          });
          if (!result.ok) return { ok: false, error: result.error };
          return { ok: true, message: `Done, I set up ${result.summary}`, automation: result.automation };
    }
    if (action === 'list') {
          const rows = await listAutomations(ctx.id);
          if (!rows.length) return { ok: true, message: 'No automation is set up yet.' };
          return { ok: true, message: rows.map((row) => `#${row.id} ${describeAutomation(row)}`).join('\n'), automations: rows };
    }
    if (action === 'delete') {
      const removed = await deleteAutomation(ctx.id, args.id);
          return removed ? { ok: true, message: 'Removed.' } : { ok: false, error: 'No automation with that id.' };
    }
    return { ok: false, error: 'action must be create, list or delete.' };
}