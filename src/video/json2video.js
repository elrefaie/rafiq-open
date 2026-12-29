// JSON2Video: assembles a video from scenes (text/images/audio) and renders an MP4.
// Important: this is not scene generation from a description like Fablun, it is assembly. With no
// images it makes titles on a background, so it is used for narrated text or for titles.
import { config } from '../config.js';
import { logger } from '../logger.js';

const DONE = new Set(['done', 'error', 'timeout']);

export function ready() {
  return Boolean(config.video.json2videoKey);
}

async function call(path, init = {}) {
  const url = `${config.video.json2videoBaseUrl}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: { 'x-api-key': config.video.json2videoKey, 'content-type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }
  if (!res.ok || data.success === false) {
    throw new Error(`JSON2Video ${res.status}: ${data.message || raw.slice(0, 300)}`);
  }
  return data;
}

// The text is split into scenes, each scene a title on screen. The first 4 lines only.
export function buildMovie({ prompt, seconds = 10 }) {
  const duration = Math.min(Math.max(Number(seconds) || 10, 3), 60);
  const lines = String(prompt)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4);
  const parts = lines.length ? lines : [String(prompt).trim().slice(0, 280)];
  const per = Math.max(2, Math.round(duration / parts.length));

  return {
    resolution: 'full-hd',
    draft: false,
    scenes: parts.map((text) => ({
      duration: per,
      elements: [{ type: 'text', text: text.slice(0, 280) }],
    })),
  };
}

export async function make({ prompt, seconds = 10 }) {
  const movie = buildMovie({ prompt, seconds });
  const created = await call('/movies', { method: 'POST', body: JSON.stringify(movie) });
  const project = created.project;
  if (!project) throw new Error('JSON2Video returned no project id');

  const deadline = Date.now() + config.video.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, config.video.pollMs));
    const poll = await call(`/movies?project=${encodeURIComponent(project)}`);
    const status = poll.movie?.status;
    if (status === 'done') {
      return {
        provider: 'json2video',
        url: poll.movie.url,
        seconds: poll.movie.duration ? Math.round(poll.movie.duration) : seconds,
        resolution: `${poll.movie.width || 1920}x${poll.movie.height || 1080}`,
        project,
        remaining_seconds: poll.remaining_quota?.time,
      };
    }
    if (status && DONE.has(status)) {
      throw new Error(`JSON2Video ${status}: ${poll.movie?.message || 'rendering stopped'}`);
    }
  }

  logger.warn('json2video render still running', { source: 'video.json2video', project });
  throw new Error(`JSON2Video is still rendering (project ${project}). Ask for the result in a minute.`);
}

export async function status(project) {
  const poll = await call(`/movies?project=${encodeURIComponent(project)}`);
  return {
    provider: 'json2video',
    status: poll.movie?.status || 'unknown',
    url: poll.movie?.url || null,
    project,
    remaining_seconds: poll.remaining_quota?.time,
  };
}
