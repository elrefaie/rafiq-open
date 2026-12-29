// Media storage: images and voice notes arriving from Telegram are stored here so they can be shown
// in the chat on the web. They are tied to the user, and reading checks the owner.
import { query } from './db.js';

const MAX_BYTES = 8 * 1024 * 1024;

export async function saveMedia(userId, { kind, mime, bytes }) {
  if (!userId || !bytes || !bytes.length) return null;
  if (bytes.length > MAX_BYTES) return null;
  const { rows } = await query(
    `INSERT INTO media (user_id, kind, mime, bytes) VALUES ($1,$2,$3,$4) RETURNING id`,
    [userId, String(kind || 'file'), String(mime || 'application/octet-stream'), bytes],
  );
  return Number(rows[0]?.id) || null;
}

export async function getMedia(userId, id) {
  const { rows } = await query(
    'SELECT id, kind, mime, bytes FROM media WHERE id = $1 AND user_id = $2',
    [Number(id) || 0, userId],
  );
  return rows[0] || null;
}

// The marker stored in the message text: the chat knows from it that there is media to show.
export function mediaMarker(id, kind) {
  return id ? `[[media:${id}:${kind || 'file'}]]` : '';
}

export function parseMediaMarker(content) {
  const match = String(content || '').match(/^\[\[media:(\d+):([a-z]+)\]\]\s*/);
  if (!match) return null;
  return {
    id: Number(match[1]),
    kind: match[2],
    rest: String(content || '').slice(match[0].length).trim(),
  };
}

// The user's last media of a given kind - used when a new message points at an older image
// (like "edit my photo") so the model actually sees it instead of imagining it.
export async function recentMedia(userId, { kind = 'photo', minutes = 120 } = {}) {
  const { rows } = await query(
    `SELECT id, kind, mime, bytes FROM media
      WHERE user_id = $1 AND kind = $2 AND created_at > now() - ($3 || ' minutes')::interval
      ORDER BY id DESC LIMIT 1`,
    [userId, kind, String(Number(minutes) || 120)],
  );
  return rows[0] || null;
}
