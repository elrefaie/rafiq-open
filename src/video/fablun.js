// Fablun (H3 Pro): a video scene generated from a written description.
// An Ark-compatible API: a task is created and polled until it finishes.
// The whole credit is free at first (one dollar, about eight 5-second clips), and there is no
// automatic upgrade.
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
    throw new Error(`Fablun ${res.status}: ${message}`);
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
  if (!id) throw new Error(`Fablun returned no id: ${JSON.stringify(task).slice(0, 200)}`);

  const deadline = Date.now() + config.video.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, config.video.pollMs));
    const job = await call(`/contents/generations/tasks/${encodeURIComponent(id)}`, {
      headers: headers(),
    });
    if (job.status === DONE) {
      const url = job.content?.video_url || job.video_url || null;
      if (!url) throw new Error('Fablun finished without a video link');
      return { provider: 'fablun', url, seconds: duration, resolution: '480p', task_id: id };
    }
    if (FAILED.has(job.status)) {
      throw new Error(`Fablun ${job.status}: ${job.error?.message || 'no details'}`);
    }
  }

  logger.warn('fablun task still rendering', { source: 'video.fablun', task_id: id });
  throw new Error(
    `Fablun is still rendering the scene (task ${id}). Ask for the result in a minute and it will be checked.`,
  );
}

// Polling an existing task instead of starting over (a video is billed only once).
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
