// محوّل لأي API متوافق مع OpenAI (OpenAI، Groq، OpenRouter، غيرهم).
// نفس الكود بيتكرر لكل مزوّد بإعداداته، عشان الراوتينج يبقى مجرد اختيار عميل.
import { config } from '../config.js';
import { postJson } from './fetch-retry.js';

function toOpenAiTool(tool) {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  };
}

// أجزاء الوسيط (من src/media.js). الصور بس اللي المزوّد ده بيقراها هنا،
// وأي حاجة تانية بتتحول لسطر بيقول إنها مرفقة.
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
      text: '[مرفق مع الرسالة ملف مش مدعوم على المزوّد الحالي.]',
    });
  }
  return out;
}

// بعض المزوّدين (Cloudflare Workers AI) بيرفضوا content لو جاله array
// ("Type mismatch of '/messages/0/content', 'array' not in 'string'").
// الدالة دي بتحوّل أي content لستring قبل ما يتبعت.
export function flattenContent(content) {
  if (content == null) return content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return String(part.text || '');
        if (part?.type === 'image_url') return '[صورة مرفقة]';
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

// كل مزوّد متوافق مع OpenAI = عميل بإعداداته هو.
// الحصة المجانية على جروق بتتحسب لكل موديل لوحده، فقايمة موديلات = حصة أكبر.
// بنجرّب كل موديل بالترتيب، وأول واحد بيرد بنستخدمه.
export function createClient({ name, apiKey, model, models = [], baseUrl, transcribeModel = '', extraHeaders = {} }) {
  const modelList = (models && models.length ? models : [model]).filter(Boolean);
  // Cloudflare مش بيقبل content كـarray، فبنبعتله نص دايمًا.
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

        // لو فيه أكتر من موديل، منعملش إعادة محاولة جوه الموديل الواحد:
        // بننقل للموديل اللي بعده على طول، عشان الحصة تتنوّع والرد ييجي أسرع.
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
      throw lastError || new Error(`${name}: كل الموديلات فشلت`);
    },
    // تفريغ الصوت (Groq Whisper). الـAPI هنا multipart مش JSON، فبنستخدم fetch مباشرة.
    // ده احتياطي بس: الأساسي Gemini لأنه بيفهم العامية المصرية أحسن.
    async transcribe({ data, mimeType = 'audio/ogg' }) {
      if (!transcribeModel) throw new Error(`تحويل الصوت مش متظبط على ${name}`);
      const ext = (String(mimeType).split('/')[1] || 'ogg').split(';')[0];
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(String(data), 'base64')], { type: mimeType }), `voice.${ext}`);
      form.append('model', transcribeModel);
      form.append('language', 'ar');
      form.append('response_format', 'json');
      form.append('prompt', 'رسالة صوتية بالعامية المصرية.');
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
