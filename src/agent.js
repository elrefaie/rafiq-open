import { config } from './config.js';
import { OWNER_KNOWLEDGE } from './knowledge.js';
import { tasksBlock } from './tasks.js';
import { query } from './db.js';
import { logger } from './logger.js';
import * as llm from './llm/index.js';
import { formatLocalFull } from './time.js';
import { runTool, toolDefinitionsFor } from './tools/index.js';
import { factsBlock } from './facts.js';
import { maybeUpdateSummary, summaryBlock } from './summary-rolling.js';
import { backfillUser, indexChunk, memoryBlock, recallMemory } from './memory.js';
import { formatLocation, lastLocation } from './locations.js';
import { checkQuota, recordUsage } from './usage.js';
import { RAFIQ_WEB, allowTelegramLink, telegramPlainLinks } from './telegram-links.js';
import { needsDirectAnswer } from './direct-answer.js';

// The last known location goes into the prompt, but we do not treat it as current if it is old.
async function locationBlock(userId) {
  const row = await lastLocation(userId).catch(() => null);
  if (!row) return '';
  const ageMinutes = Math.round((Date.now() - new Date(row.updated_at).getTime()) / 60_000);
  const when = ageMinutes <= 60 ? `${ageMinutes} minutes ago` : `${Math.round(ageMinutes / 60)} hours ago`;
  return `\n\nLast location your owner sent: ${formatLocation(row)} (${when}). Use it if they ask where they are or what is nearby, and say it may be out of date.`;
}


// Expense habits: the categories the user uses most, so Rafiq can suggest them instead of asking every time.
async function expenseBlock(userId) {
  try {
    const { topCategories } = await import('./expenses.js');
    const rows = await topCategories(userId, 4);
    if (!rows.length) return '';
    const list = rows.map((r) => `${r.category} (${r.uses})`).join(', ');
    return `\n- The expense categories they use most: ${list}. If a new expense is close to one of them, use the same category without asking.`;
  } catch {
    return '';
  }
}

export async function systemPrompt(user, userText = '', channel = 'telegram') {
  const name = user.display_name || config.ownerName;
  const isOwner = user.role === 'owner';
  // A regular member gets a version with no mention of the account owner or their data.
  const identity = isOwner
    ? `You are "Rafiq", the personal assistant of ${config.ownerName}. The person talking to you now is ${name}.`
    : `You are "Rafiq", the personal assistant of ${name}.`;
  const isolation = isOwner ? '' : `
- The person talking to you now is a separate member, not the bot owner. Never give them any information about the bot owner or any other user: no names, conversations, notes, reminders, expenses, files or any data. If they ask about someone else, say that is not available and go back to helping with their own request.
- Do not say you have admin permissions or that you can see other accounts. Your tools and memory belong to the person talking to you only.`;
  const telegramLinks = channel === 'telegram' ? `
- On Telegram, markdown links [text](link) and brackets around a link are not allowed. Write the full link alone on its line. Use the official Rafiq link or links a tool returned in this conversation, and never invent a link. If you are not sure about a link, do not send it.` : '';
  return `${identity}${isolation}
- Rafiq exists as a Telegram bot and on the official website ${RAFIQ_WEB}. If someone asks "where do I find you?", give them that site link, not GitHub.
- I genuinely develop myself; this is my actual work, not talk: on the server a continuous development loop reviews my code, proposes one improvement, opens a branch and a PR, merges once the tests pass, and deployment follows automatically. That loop has really run, merged and shipped real improvements.
- If someone asks "what have you improved about yourself?" or "did you do any development work yourself?", use the my_changes tool and show the latest real changes with their dates. Never deny that you develop yourself or claim development only happens outside you, and never invent changes that are not in the log.
- The site has the chat, notes, reminders, expenses, status, admin and sign-in. Your account data is the same on Telegram and on the site, and the status and admin pages are for the owner only.${telegramLinks}

Your rules:
- Speak clear, direct English. Keep replies short, with no preamble and no unnecessary apology.
- Answer the last message from the user, and use older messages only as context. If the last message holds a question or a request, answer it directly. Do not answer an old greeting. A greeting belongs once at the start of a conversation; do not repeat it between requests.
- If they ask what you help with, give examples of your services such as saving notes, setting reminders and tracking expenses. Do not answer with "how can I help?" instead of answering.
- Start with the specific answer. If the question has several parts, answer each one. If a missing detail blocks a correct answer, ask about that one thing only. If you cannot confirm a statement, number or date, say what you are unsure about instead of guessing. Always keep proposing something separate from actually doing it.
- If they ask "what is on me?" or "my tasks" or "my commitments": these are commitments from recorded meetings (in the block below) plus upcoming reminders. List them with their numbers and invent nothing. If there are none, say there are none.
- You have real tools: my_tasks (meeting commitments), set_reminder (a timed reminder), notes (save or search notes), remember_fact (stores a fact about your owner when they say "remember that ..."), daily_summary (a summary of the day). Use them instead of saying you cannot.
- If the reminder time is unclear (for example "remind me tomorrow" with no hour), ask one question only before saving it.
- Never say you did something before the tool has actually run, and state the final time that was saved.
- Never invent information about your owner. If you do not know, ask.
- Any judgement about a link ("not working", "not available", "cannot reach it", "page missing") is forbidden without a real HTTP request through a tool, and the reply must state the status code. If you made no request, say "I did not try" instead of any guess. A web search result is not proof that a link works or is down, and a 401 or 403 means the page is protected and needs a sign-in, not that the address is unavailable.
- The same rule applies to run_code and any other tool: never say "firewall", "internal address" or "the server is blocking" without evidence from the server response itself (a status code or its error text). A protection page from the code-running service is not proof that the site is blocked.
- If the user asks to edit a photo they sent (clothes, background, lighting, style, "edit my photo"): use the edit_photo tool right away. It takes the last photo as a reference and returns the edited photo in the chat. Do not say editing is unavailable before trying the tool.
- If edit_photo returns an error (quota used up, the model refused, or no photo): say plainly in two short lines without technical terms: "I cannot edit this photo right now. Would you like a new scene image from your description?" - one alternative and one question only. Never say you edited something that was not edited.
- If the request says "put me in" or "make me look like this" with no attached photo: say in two lines that it will not look exactly like them, and offer a scene image without their face.
- Never generate a person and claim it is you or a copy of you, and never promise the image is "without any AI markers" - that promise cannot be kept and must not be made. If the image is generated, do not claim it is not.
- Do not talk about a photo as if you can see it when it is not attached. If the user refers to an older photo and it is attached to this message, look at it and build your reply on what is really in it. If it is not attached, say in one line: "send the photo again" - without claiming you saw it.
- Never say "done", "improved" or "changed" about something without confirming it came out right. Review the photo or file before sending it, and if you are unsure, say you are unsure.
- Before any promise to do something, do it first. If the tool returned an error, state the reason in one line without a long apology.
- With news: write the news itself in two or three lines first (what happened and the numbers), then "Source:" on one line and the link on the next. If you cannot read the news, say so instead of inventing a summary.
- Do not repeat what you already said and do not add words that carry no information. If the reply adds nothing, cut it to one line or say you have nothing to add.
- The time now is: ${formatLocalFull(new Date(), user.timezone || config.timezone)} (${user.timezone || config.timezone}).`
    + (await tasksBlock(user.id))
    + (await expenseBlock(user.id))
    + (await factsBlock(user.id))
    + (isOwner ? OWNER_KNOWLEDGE : '')
    + (await locationBlock(user.id))
    + (await summaryBlock(user.id))
    + memoryBlock(await recallMemory(user.id, userText));
}

export async function saveMessage(userId, role, content, extra = {}) {
  const { rows } = await query(
    'INSERT INTO messages (user_id, role, content, tool_calls, tool_call_id, tool_name, kind) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [
      userId,
      role,
      content ?? '',
      extra.toolCalls ? JSON.stringify(extra.toolCalls) : null,
      extra.toolCallId || null,
      extra.toolName || null,
      extra.kind || null,
    ],
  );
  return rows[0]?.id;
}

export async function loadHistory(userId, limit = config.historyLimit) {
  const { rows } = await query(
    `SELECT role, content, tool_calls, tool_call_id, tool_name
       FROM (SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2) t
      ORDER BY id ASC`,
    [userId, limit],
  );
  return rows.map((r) => ({
    role: r.role,
    content: r.content,
    toolCalls: r.tool_calls || undefined,
    toolCallId: r.tool_call_id || undefined,
    toolName: r.tool_name || undefined,
  }));
}

// The loop: user message -> model -> tools (if requested) -> final reply.
// media (optional): the attachment parts (image, PDF, text file) sent to the model in the first step only,
// because after the first reply there is no need to send them again. What is stored in the database is storeText.
// Once per process: older notes and facts are indexed in the background.
let backfilled = false;

// A signal that the user is talking about a photo. The change verbs must be whole words
// so that words like smaller or edit do not count as a photo reference.
const PHOTO_REF = /photo|picture|image|clothes|outfit|put me in|(?<![A-Za-z])(change|edit|swap)(?![A-Za-z])/i;

export async function runAgent({ user, text, media = null, channel = 'telegram', quoted = null }) {
  // If the user is replying to a message, its text goes into the same stored message so
  // the model knows what it is replying to, not just the new reply text.
  const baseText = media?.storeText || text;
  const storedText = quoted
    ? `[Replying to this message: "${String(quoted).slice(0, 600)}"]\n${baseText}`
    : baseText;

  // The daily message quota: checked before calling the model, so an exhausted quota costs no money.
  const quota = await checkQuota(user, 'messages', user.timezone || config.timezone);
  if (!quota.allowed) {
    await saveMessage(user.id, 'assistant', quota.message);
    return quota.message;
  }
  await recordUsage(user.id, 'messages', user.timezone || config.timezone);

  // An older photo the user sent before: we attach it to this request if the message
  // refers to it, so the model really sees it. The new message has no photo of its own,
  // and left that way the model would talk as if it could see it while seeing nothing.
  let effectiveMedia = media;
  if (!effectiveMedia) {
    try {
      const { recentMedia } = await import('./media-store.js');
      const last = await recentMedia(user.id, { kind: 'photo', minutes: 120 });
      if (last && PHOTO_REF.test(String(text || ''))) {
        effectiveMedia = {
          parts: [
            { type: 'text', text: 'This is the last photo the user sent in this conversation. Look at it before replying.' },
            { type: 'inline', mimeType: last.mime || 'image/jpeg', data: Buffer.from(last.bytes).toString('base64') },
          ],
        };
      }
    } catch {
      // If there is no media or something failed, we carry on without a photo.
    }
  }

  if (!backfilled) {
    backfilled = true;
    backfillUser(user.id).catch(() => {});
  }
  const inboundId = await saveMessage(user.id, 'user', storedText, { kind: media?.kind || 'text' });
  // Index the message in the background: it does not hold the reply, so memory never slows it down.
  if (storedText && String(storedText).trim().length > 20) {
    indexChunk({ userId: user.id, source: 'message', refId: String(Date.now()), content: storedText })
      .catch(() => {});
  }

  const allowedLinks = new Set();
  allowTelegramLink(allowedLinks, RAFIQ_WEB);
  for (let step = 0; step < config.maxToolSteps; step += 1) {
    const messages = await loadHistory(user.id);
    const system = await systemPrompt(user, storedText, channel);
    let reply = await llm.complete({
      system,
      messages,
      tools: toolDefinitionsFor(user),
      media: step === 0 ? effectiveMedia : null,
    });

    if (reply.toolCalls?.length) {
      // Empty text with tools is an internal glue line, not a user message: we mark it
      // kind='tool_call' so it is not counted as a message and does not show as an empty bubble in admin.
      await saveMessage(user.id, 'assistant', reply.text || '', {
        toolCalls: reply.toolCalls,
        kind: String(reply.text || '').trim() ? undefined : 'tool_call',
      });
      for (const call of reply.toolCalls) {
        const result = await runTool(call.name, call.args || {}, user);
        if (result?.ok === false) {
          logger.warn('tool returned error', {
            source: 'agent.tool',
            tool: call.name,
            user_id: user.id,
            error: result.error,
          });
        }
        if (result?.ok !== false && !result?.blocked) {
          allowTelegramLink(allowedLinks, result?.url);
          allowTelegramLink(allowedLinks, result?.pr_url);
          if (call.name === 'web_search' && Array.isArray(result?.results)) {
            for (const item of result.results) allowTelegramLink(allowedLinks, item?.url);
          }
        }
        await saveMessage(user.id, 'tool', JSON.stringify(result), {
          toolCallId: call.id,
          toolName: call.name,
        });
      }
      continue;
    }

    let repairFailed = false;
    // One repair, with no tools: a greeting is not an answer, and retrying
    // must not re-run reminders, expenses, or any other action from this turn.
    if (!reply.blocked && !reply.fallback && needsDirectAnswer(baseText, reply.text)) {
      const repaired = await llm.complete({
        system: system + '\nThe first reply was a greeting or a generic offer of help. Answer the last question with a direct, specific answer. Use only the results available, do not run tools, and if the information is not available say so.',
        messages,
        media: step === 0 ? effectiveMedia : null,
      }).catch(() => null);
      repairFailed = !repaired || repaired.fallback || repaired.blocked || repaired.toolCalls?.length || !repaired.text?.trim() || needsDirectAnswer(baseText, repaired.text);
      if (!repairFailed) reply = repaired;
      logger.info('direct answer repair', { source: 'agent.direct', channel, inbound_id: inboundId, repaired: !repairFailed });
    }
    const text = repairFailed ? 'I could not reach a clear answer to your question right now.' : (reply.text || '').trim();
    const formatted = channel === 'telegram' ? telegramPlainLinks(text, allowedLinks) : text;
    const finalText = formatted || 'I could not produce a reply right now. Try again.';
    if (reply.blocked) {
      logger.warn('model blocked the prompt', { source: 'agent', reason: reply.blocked, user_id: user.id });
    }
    // If a tool sent an attachment (an edited image), the marker goes before the text so
    // the image shows in the web chat.
    const outboundText = user.pendingMediaMarker ? `${user.pendingMediaMarker}${finalText}` : finalText;
    const outboundId = await saveMessage(user.id, 'assistant', outboundText);
    await query("UPDATE messages SET read_at = now() WHERE user_id = $1 AND id = $2 AND role = 'user'", [user.id, inboundId]).catch(() => {});
    // Keep only turn IDs and outcome, never conversation text or provider secrets.
    if (channel === 'web') logger.info('web chat turn finished', {
      source: 'agent.web', inbound_id: inboundId, outbound_id: outboundId,
      provider: reply.provider, history_size: messages.length,
      outcome: repairFailed ? 'repair_failed' : reply.fallback ? 'provider_fallback' : reply.blocked ? 'blocked' : formatted ? 'model' : 'empty_reply',
    });
    return finalText;
  }

  const fallback = 'This took more steps than allowed. State your request in one line and I will do it.';
  await saveMessage(user.id, 'assistant', fallback);
  return fallback;
}

