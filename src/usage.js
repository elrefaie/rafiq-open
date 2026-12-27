// Usage quotas: a daily counter per user in the database (not in memory) so it stays correct after
// any restart or deploy. The owner is exempt from quotas, and the limits come from environment
// variables. The daily quota is counted in the user's own timezone.
import { config } from './config.js';
import { query } from './db.js';

export const USAGE_KINDS = ['messages', 'searches', 'images', 'videos', 'image_edits'];

const LABELS = {
  messages: 'messages',
  searches: 'searches',
  images: 'images',
  image_edits: 'image edits',
  videos: 'videos',
};

export function limitFor(kind, user) {
  if (user?.role === 'owner') return Infinity;
  const value = Number(config.limits?.[kind] || 0);
  return value > 0 ? value : Infinity;
}

export async function usageToday(userId, tz = config.timezone) {
  const { rows } = await query(
    `SELECT messages, searches, images, videos, image_edits
       FROM usage_daily
      WHERE user_id = $1 AND day = (now() AT TIME ZONE $2)::date`,
    [userId, tz],
  );
  return rows[0] || { messages: 0, searches: 0, images: 0, videos: 0, image_edits: 0 };
}

export async function recordUsage(userId, kind, tz = config.timezone) {
  if (!USAGE_KINDS.includes(kind)) return null;
  const { rows } = await query(
    `INSERT INTO usage_daily (user_id, day, ${kind})
     VALUES ($1, (now() AT TIME ZONE $2)::date, 1)
     ON CONFLICT (user_id, day) DO UPDATE SET ${kind} = usage_daily.${kind} + 1
     RETURNING messages, searches, images, videos, image_edits`,
    [userId, tz],
  );
  return rows[0] || null;
}

// allowed=false means the quota is used up, and the message is ready to send to the user as it is.
export async function checkQuota(user, kind, tz = config.timezone) {
  const limit = limitFor(kind, user);
  if (limit === Infinity) return { allowed: true, used: null, limit: null };
  const usage = await usageToday(user.id, tz);
  const used = Number(usage[kind] || 0);
  if (used < limit) return { allowed: true, used, limit };
  return { allowed: false, used, limit, message: quotaMessage(kind, limit) };
}

export function quotaMessage(kind, limit) {
  const label = LABELS[kind] || kind;
  return `Today's ${label} limit is used up (${limit}). The limit comes back tomorrow, and if you need more, ask the owner.`;
}

// For the owner: every user's usage today.
export async function usageReport(tz = config.timezone) {
  const { rows } = await query(
    `SELECT u.id, u.display_name, u.role, u.status,
            COALESCE(d.messages, 0) AS messages,
            COALESCE(d.searches, 0) AS searches,
            COALESCE(d.images, 0) AS images,
            COALESCE(d.videos, 0) AS videos,
            (SELECT count(*)::int FROM error_log e
              WHERE e.user_id = u.id AND e.created_at > now() - interval '24 hours') AS errors_24h
       FROM users u
       LEFT JOIN usage_daily d
         ON d.user_id = u.id AND d.day = (now() AT TIME ZONE $1)::date
      ORDER BY u.id`,
    [tz],
  );
  return rows;
}
