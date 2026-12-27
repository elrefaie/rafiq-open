1
2
3
4
5
6
7
8
9
10
11
12
13
14
15
16
17
18
19
20
21
22
23
24
25
26
27
28
29
30
31
32
33
34
35
36
37
38
39
40
41
42
43
44
45
46
47
48
49
50
51
52
53
54
55
56
57
58
59
60
61
62
63
64
65
66
67
68
69
70
71
72
73
74
75
76
77
78
79
80
81
82
83
84
85
86
87
88
89
90
91
92
93
94
95
96
97
98
99
100
101
102
103
104
105
106
107
108
109
110
111
112
113
114
115
116
117
118
119
120
121
122
123
124
125
126
127
128
129
130
131
132
133
134
135
136
137
138
139
140
141
142
143
144
145
146
147
148
149
150
151
152
153
154
155
156
157
158
159
160
161
162
163
164
165
166
167
168
169
170
171
172
173
174
175
176
177
178
179
180
181
182
183
184
185
186
187
188
189
190
191
192
193
194
195
196
197
198
199
200
201
202
203
204
205
206
207
208
209
210
211
212
213
214
215
// Gemini adapter (the free Google AI Studio tier).
// Uses generateContent with function calling, and reads images, PDFs and audio
// exactly like text (inline data), so no other service is needed.
import { config } from '../config.js';
import { postJson } from './fetch-retry.js';
import { logger } from '../logger.js';


function toGeminiSchema(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' && typeof value === 'string') out.type = value.toUpperCase();
    else if (key === 'properties') {
      out.properties = {};
      for (const [k, v] of Object.entries(value)) out.properties[k] = toGeminiSchema(v);
    } else if (key === 'items') out.items = toGeminiSchema(value);
    else if (['description', 'required', 'enum', 'format'].includes(key)) out[key] = toGeminiSchema(value);
    // Any other key (additionalProperties, default...) is rejected by Gemini
  }
  return out;
}


function toGeminiTool(tool) {
  return {
    name: tool.name,
    description: tool.description,
    parameters: toGeminiSchema(tool.parameters),
  };
}


function safeParse(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : { result: value };
  } catch {
    return { result: String(text ?? '') };
  }
}


// Attachment parts (from src/media.js) -> Gemini parts.
function toGeminiPart(part) {
  if (!part) return null;
  if (part.type === 'text') return part.text ? { text: part.text } : null;
  if (part.type === 'inline') return { inlineData: { mimeType: part.mimeType, data: part.data } };
  return null;
}


// Conversation history (the same shape stored in the database) -> Gemini contents.
// Important: Gemini 3 models reject a functionCall without its original thoughtSignature,
// so the signature is kept with every tool call and sent back unchanged.
export function buildContents(messages, media = null) {
  const contents = [];
  const push = (role, parts) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };


  const signedCalls = new Set();
  for (const m of messages) {
    for (const call of m.toolCalls || []) {
      if (call.thoughtSignature) signedCalls.add(call.id);
    }
  }


  for (const m of messages) {
    if (m.role === 'user') {
      if (m.content) push('user', [{ text: m.content }]);
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const call of m.toolCalls || []) {
        if (call.thoughtSignature) {
          parts.push({
            functionCall: { name: call.name, args: call.args || {} },
            thoughtSignature: call.thoughtSignature,
          });
        } else {
          // An old call without a signature: sent as a text description instead of a functionCall so the request is not rejected
          parts.push({ text: `[Ran tool ${call.name} with input ${JSON.stringify(call.args || {})}]` });
        }
      }
      if (parts.length) push('model', parts);
    } else if (m.role === 'tool') {
      if (signedCalls.has(m.toolCallId)) {
        push('user', [
          { functionResponse: { name: m.toolName || 'tool', response: safeParse(m.content) } },
        ]);
      } else {
        push('user', [{ text: `[Tool result ${m.toolName || 'tool'}: ${m.content}]` }]);
      }
    }
  }


  // The current message's attachments go with the last user message (the image or the file itself).
  const mediaParts = (media?.parts || []).map(toGeminiPart).filter(Boolean);
  if (mediaParts.length) {
    const last = contents[contents.length - 1];
    if (last && last.role === 'user') last.parts.push(...mediaParts);
    else contents.push({ role: 'user', parts: mediaParts });
  }


  return contents;
}


// Gemini rejects any functionCall that is not followed straight away by a functionResponse, and any
// history that starts mid-conversation (a window of the last N messages) can cut a call/response pair
// or start on a model turn. So the shape is fixed before sending: the list starts on a user message, and
// any call without a response (or response without a call) becomes plain text instead of failing the request.
function callAsText(part) {
  const name = part.functionCall?.name || 'tool';
  return { text: `[Ran tool ${name} with input ${JSON.stringify(part.functionCall?.args || {})}]` };
}


function responseAsText(part) {
  const name = part.functionResponse?.name || 'tool';
  return { text: `[Tool result ${name}: ${JSON.stringify(part.functionResponse?.response ?? {})}]` };
}


export function sanitizeContents(contents) {
  while (contents.length && contents[0].role !== 'user') contents.shift();
  for (let i = 0; i < contents.length; i += 1) {
    const turn = contents[i];
    if (turn.role === 'user') {
      const prev = contents[i - 1];
      const prevNames = new Set(
        (prev?.role === 'model' ? prev.parts : []).filter((p) => p.functionCall).map((p) => p.functionCall.name),
      );
      turn.parts = turn.parts.map((p) =>
        p.functionResponse && !prevNames.has(p.functionResponse.name) ? responseAsText(p) : p,
      );
      continue;
    }
    const calls = turn.parts.filter((p) => p.functionCall);
    if (!calls.length) continue;
    const next = contents[i + 1];
    const nextNames = new Set(
      (next?.role === 'user' ? next.parts : []).filter((p) => p.functionResponse).map((p) => p.functionResponse.name),
    );
    if (calls.some((p) => !nextNames.has(p.functionCall.name))) {
      turn.parts = turn.parts.map((p) =>
        p.functionCall && !nextNames.has(p.functionCall.name) ? callAsText(p) : p,
      );
    }
  }
  return contents;
}


// Last resort: if Gemini rejects the call/response ordering (400 INVALID_ARGUMENT), the request is sent
// once more with a flattened history: every tool call and every result becomes plain text, so no
// functionCall is left orphaned. The model still sees every tool result, but the request is not rejected.
export function flattenContents(contents) {
  return contents.map((turn) => ({
    role: turn.role,
    parts: turn.parts.map((p) => {
      if (p.functionCall) return callAsText(p);
      if (p.functionResponse) return responseAsText(p);
      return p;
    }),
  }));
}

async function generate(body) {
  const { apiKey, model, baseUrl } = config.llm.gemini;
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const res = await postJson(url, { headers: { 'x-goog-api-key': apiKey }, body });
  const raw = res.raw;
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${raw.slice(0, 600)}`);


  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Gemini returned non-JSON: ${raw.slice(0, 300)}`);
  }
}


function textOf(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}


export async function complete({ system, messages, tools = [], media = null }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: sanitizeContents(buildContents(messages, media)),
    generationConfig: { temperature: 0.4, maxOutputTokens: config.maxOutputTokens },
  };
  if (tools.length) body.tools = [{ functionDeclarations: tools.map(toGeminiTool) }];


  let data;
  try {
    data = await generate(body);
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    if (!/^Gemini 400/.test(message) || !/function call turn/i.test(message)) throw err;
    logger.warn('gemini rejected the call/response ordering - retrying with a flattened history', { source: 'llm.gemini' });
    data = await generate({ ...body, contents: flattenContents(body.contents) });
  }
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const toolCalls = parts
    .filter((p) => p.functionCall)
    .map((p, i) => ({
      id: `call_${Date.now()}_${i}`,
      name: p.functionCall.name,
      args: p.functionCall.args || {},
      // Gemini 3 returns a signature that must be sent back with the call in the next reply
      thoughtSignature: p.thoughtSignature || p.thought_signature || null,
    }));


  const finishReason = data?.candidates?.[0]?.finishReason;
  const promptFeedback = data?.promptFeedback?.blockReason;
  return { text: textOf(data), toolCalls, finishReason, blocked: promptFeedback || null };
}


// Voice message transcription: a call with no tools that returns the text only.
const TRANSCRIBE_PROMPT = `You transcribe voice messages.
Write exactly what was said, in the language it was spoken in: keep the speaker's own language and keep English words in English.
No explanation, no commentary, no numbering and no speaker names.
If the recording has no understandable speech, write only: [no clear speech]`;


export async function transcribe({ data, mimeType }) {
  const body = {
    systemInstruction: { parts: [{ text: TRANSCRIBE_PROMPT }] },
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType, data } }, { text: 'Transcribe this recording.' }],
      },
    ],
    generationConfig: { temperature: 0, maxOutputTokens: 2048 },
  };
  return textOf(await generate(body));
}
