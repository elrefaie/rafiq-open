// تخزين الوسائط: الصور والفويس اللي بتوصل من تليجرام بتتحفظ هنا عشان تتعرض
// في الشات على الويب. مربوطة بالمستخدم، والقراءة بتتحقق من صاحبها.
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

// العلامة اللي بتتخزن في نص الرسالة: الشات بيعرف منها إن فيه وسيط يعرضه.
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

// آخر وسيط من نوع معيّن للمستخدم — بنستخدمه لما رسالة جديدة تشاور على صورة
// قديمة (زي «عدّل صورتي») عشان الموديل يبقى شايفها فعلًا مش متخيلها.
export async function recentMedia(userId, { kind = 'photo', minutes = 120 } = {}) {
  const { rows } = await query(
    `SELECT id, kind, mime, bytes FROM media
      WHERE user_id = $1 AND kind = $2 AND created_at > now() - ($3 || ' minutes')::interval
      ORDER BY id DESC LIMIT 1`,
    [userId, kind, String(Number(minutes) || 120)],
  );
  return rows[0] || null;
}
