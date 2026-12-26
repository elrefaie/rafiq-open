// فابلن (Fablun H3 Pro): توليد مشهد فيديو من وصف مكتوب.
// واجهة متوافقة مع Ark: بنعمل task، وبنسأل عليه لحد ما يخلص.
// كل الرصيد مجاني في الأول (دولار ≈ ٨ مقاطع ٥ ثواني)، ومفيش أي ترقية تلقائية.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { logger } from '../logger.js';

const DONE = 'succeeded';
const FAILED = new Set(['failed', 'expired', 'cancelled']);
const DURATIONS = [5, 10, 12];

export function ready() {
  return Boolean(config.video.fablunKey);
}

function headers() {
  return {
    authorization: `Bearer ${config.video.fablunKey}`,
    'content-type': 'application/json',
    'idempotency-key': crypto.randomUUID(),
  };
}

async function call(path, init = {}) {
  const url = `${config.video.fablunBaseUrl}${path}`;
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }
  if (!res.ok) {
    const message = data?.error?.message || data?.message || raw.slice(0, 300);
    throw new Error(`فابلن ${res.status}: ${message}`);
  }
  return data;
}

export async function make({ prompt, seconds = 5, imageUrl = null }) {
  const duration = DURATIONS.includes(Number(seconds)) ? Number(seconds) : 5;
  const content = [{ type: 'text', text: String(prompt).slice(0, 2000) }];
  if (imageUrl) {
    content.push({ type: 'image_url', image_url: { url: imageUrl }, role: 'first_frame' });
  }

  const task = await call('/contents/generations/tasks', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      model: 'h3-pro',
      content,
      resolution: '480p',
      duration,
      ratio: '16:9',
    }),
  });

  const id = task.id;
  if (!id) throw new Error(`فابلن مالوش id في الرد: ${JSON.stringify(task).slice(0, 200)}`);

  const deadline = Date.now() + config.video.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, config.video.pollMs));
    const job = await call(`/contents/generations/tasks/${encodeURIComponent(id)}`, {
      headers: headers(),
    });
    if (job.status === DONE) {
      const url = job.content?.video_url || job.video_url || null;
      if (!url) throw new Error('فابلن خلّص من غير لينك فيديو');
      return { provider: 'fablun', url, seconds: duration, resolution: '480p', task_id: id };
    }
    if (FAILED.has(job.status)) {
      throw new Error(`فابلن ${job.status}: ${job.error?.message || 'من غير تفاصيل'}`);
    }
  }

  logger.warn('fablun task still rendering', { source: 'video.fablun', task_id: id });
  throw new Error(
    `فابلن لسه بيرندر المشهد (رقم المهمة ${id}). قولي "النتيجة" بعد دقيقة وأنا أشوفها.`,
  );
}

// متابعة مهمة قديمة بدل ما نبدأ من الأول (الفيديو بيتحسب مرة واحدة بس).
export async function status(taskId) {
  const job = await call(`/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
    headers: headers(),
  });
  return {
    provider: 'fablun',
    status: job.status,
    url: job.content?.video_url || job.video_url || null,
    task_id: taskId,
  };
}
