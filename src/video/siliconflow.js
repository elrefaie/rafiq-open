// SiliconFlow on MiniMax-H3: a scene generated from a description, 5 to 15 seconds,
// 480p or 768p, and it accepts an image as the first or last frame.
// Important: personal use only. Their terms (section 3.4(p)) exclude commercial use, so any video
// from here cannot be published or monetised. That limit is also stated in the tool description.
import { config } from '../config.js';
import { logger } from '../logger.js';

const DONE = 'Succeed';
const FAILED = 'Failed';

export function ready() {
  return Boolean(config.video.siliconflowKey);
}

async function call(path, body) {
  const url = `${config.video.siliconflowBaseUrl}${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.video.siliconflowKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }
  if (!res.ok) {
    throw new Error(`SiliconFlow ${res.status}: ${data.message || raw.slice(0, 300)}`);
  }
  return data;
}

export async function make({ prompt, seconds = 5, imageUrl = null }) {
  const duration = Math.min(Math.max(Number(seconds) || 5, 5), 15);
  const payload = {
    model: 'MiniMaxAI/MiniMax-H3',
    prompt: String(prompt).slice(0, 2000),
    duration,
    resolution: '768p',
    ratio: '16:9',
  };
  if (imageUrl) payload.images = [{ url: imageUrl, role: 'first_frame' }];

  const submit = await call('/video/submit', payload);
  const requestId = submit.requestId;
  if (!requestId) throw new Error('SiliconFlow returned no requestId');

  const deadline = Date.now() + config.video.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, config.video.pollMs));
    const job = await call('/video/status', { requestId });
    if (job.status === DONE) {
      const url = job.results?.videos?.[0]?.url;
      if (!url) throw new Error('SiliconFlow finished without a video link');
      return {
        provider: 'siliconflow',
        url,
        seconds: duration,
        resolution: '768p',
        request_id: requestId,
        commercial_use: false,
      };
    }
    if (job.status === FAILED) {
      throw new Error(`SiliconFlow failed: ${job.reason || 'no details'}`);
    }
  }

  logger.warn('siliconflow task still rendering', { source: 'video.siliconflow', request_id: requestId });
  throw new Error(
    `SiliconFlow is still rendering (request ${requestId}). Ask for the result in a minute and it will be checked.`,
  );
}

export async function status(requestId) {
  const job = await call('/video/status', { requestId });
  return {
    provider: 'siliconflow',
    status: job.status,
    url: job.results?.videos?.[0]?.url || null,
    request_id: requestId,
    commercial_use: false,
  };
}
