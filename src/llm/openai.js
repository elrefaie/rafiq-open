// An adapter for any OpenAI-compatible API (OpenAI, Groq, OpenRouter and others).
// The same code is reused for each provider with its own settings, so routing is just picking a client.
import { config } from '../config.js';
import { postJson } from './fetch-retry.js';

function toOpenAiTool(tool) {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  };
}

// Attachment parts (from src/media.js). Images are the only thing this provider reads here,
// and anything else becomes a line saying it is attached.
function toOpenAiParts(parts = []) {
  const out = [];
  let skipped = 0;
  for (const part of parts) {
    if (!part) continue;
    if (part.type === 'text' && part.text) out.push({ type: 'text', text: part.text });
    else if (part.type === 'inline' && /^image\//i.test(part.mimeType)) {
      out.push({ type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } });
    } else if (part.type === 'inline') skipped += 1;
  }
  if (skipped) {
    out.push({
      type: 'text',
      text: '[A file was attached that the current provider does not support.]',
    });
  }
  return out;
}

// Some providers (Cloudflare Workers AI) reject content when it arrives as an array
// ("Type mismatch of '/messages/0/content', 'array' not in 'string'").
// This function turns any content into a string before it is sent.
export function flattenContent(content) {
  if (content == null) return content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return String(part.text || '');
        if (part?.type === 'image_url') return '[image attached]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return String(content);
}

export function buildMessages(system, messages, media = null, { flatten = false } = {}) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      const entry = { role: 'assistant', content: m.content || null };
      if (m.toolCalls?.length) {
        entry.tool_calls = m.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
        }));
      }
      out.push(entry);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId || 'call_0', content: m.content });
    }
  }

  const parts = toOpenAiParts(media?.parts);
  if (parts.length) {
    const last = out[out.length - 1];
    if (last && last.role === 'user') {
      last.content = [{ type: 'text', text: String(last.content || '') }, ...parts];
    }
  }

  if (flatten) {
    for (const entry of out) entry.content = flattenContent(entry.content);
  }
  return out;
}

// Every OpenAI-compatible provider = a client with its own settings.
// The free quota on Groq is counted per model, so a list of models means a bigger quota.
// Every model is tried in order, and the first one that answers is the one used.
export function createClient({ name, apiKey, model, models = [], baseUrl, transcribeModel = '', extraHeaders = {} }) {
  const modelList = (models && models.length ? models : [model]).filter(Boolean);
  // Cloudflare does not accept content as an array, so it always gets a string.
  const flatten = name === 'cloudflare';
  return {
    name,
    model: modelList[0],
    models: modelList,
    ready: () => Boolean(apiKey && modelList.length),
    async complete({ system, messages, tools = [], media = null }) {
      let lastError = null;
      for (const currentModel of modelList) {
        const body = {
          model: currentModel,
          messages: buildMessages(system, messages, media, { flatten }),
          temperature: 0.4,
          max_tokens: config.maxOutputTokens,
        };
        if (tools.length) {
          body.tools = tools.map(toOpenAiTool);
          body.tool_choice = 'auto';
        }

        // With more than one model, there is no retry inside a single model:
        // it moves straight to the next one, so the quota is spread and the reply comes faster.
        const res = await postJson(
          `${baseUrl}/chat/completions`,
          { headers: { authorization: `Bearer ${apiKey}`, ...extraHeaders }, body },
          { retries: modelList.length > 1 ? 0 : 2 },
        );
        const raw = res.raw;
        if (!res.ok) {
          lastError = new Error(`${name}/${currentModel} ${res.status}: ${raw.slice(0, 400)}`);
          if (![429, 500, 502, 503, 504].includes(res.status)) throw lastError;
          continue;
        }

        const data = JSON.parse(raw);
        const message = data?.choices?.[0]?.message || {};
        const toolCalls = (message.tool_calls || []).map((call, i) => {
          let args = {};
          try {
            args = JSON.parse(call.function?.arguments || '{}');
          } catch {
            args = {};
          }
          return { id: call.id || `call_${Date.now()}_${i}`, name: call.function?.name, args };
        });
        return {
          text: (message.content || '').trim(),
          toolCalls,
          finishReason: data?.choices?.[0]?.finish_reason,
          blocked: null,
          model: currentModel,
        };
      }
      throw lastError || new Error(`${name}: all models failed`);
    },
    // Audio transcription (Groq Whisper). This API is multipart, not JSON, so fetch is used directly.
    // This is only a fallback: Gemini is primary because it handles spoken dialects better.
    async transcribe({ data, mimeType = 'audio/ogg' }) {
      if (!transcribeModel) throw new Error(`Audio transcription is not set up on ${name}`);
      const ext = (String(mimeType).split('/')[1] || 'ogg').split(';')[0];
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(String(data), 'base64')], { type: mimeType }), `voice.${ext}`);
      form.append('model', transcribeModel);
      form.append('language', 'ar');
      form.append('response_format', 'json');
      form.append('prompt', 'A voice message.');
      const res = await fetch(`${baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, ...extraHeaders },
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`${name} ${res.status}: ${raw.slice(0, 300)}`);
      return String(JSON.parse(raw)?.text || '').trim();
    },
  };
}
