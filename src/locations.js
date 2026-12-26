// مواقع المستخدمين: بنحفظ آخر إحداثيات بعتها، وبنستخدمها في البرومبت عشان
// رفيق يعرف هو فين. live location بيتحدّث من edited_message.
import { query } from './db.js';

export async function saveLocation(userId, { lat, lon, accuracy = null, live = false }) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const { rows } = await query(
    `INSERT INTO user_locations (user_id, lat, lon, accuracy_m, live, updated_at)
     VALUES ($1,$2,$3,$4,$5, now())
     ON CONFLICT (user_id) DO UPDATE
       SET lat = $2, lon = $3, accuracy_m = $4, live = $5, updated_at = now()
     RETURNING lat, lon, accuracy_m, live, updated_at`,
    [userId, latitude, longitude, accuracy == null ? null : Number(accuracy), Boolean(live)],
  );
  return rows[0] || null;
}

export async function lastLocation(userId) {
  const { rows } = await query(
    'SELECT lat, lon, accuracy_m, live, updated_at FROM user_locations WHERE user_id = $1',
    [userId],
  );
  return rows[0] || null;
}

export function formatLocation(row) {
  if (!row) return '';
  const accuracy = row.accuracy_m ? ` (±${Math.round(Number(row.accuracy_m))}م)` : '';
  const live = row.live ? ' (live)' : '';
  return `${Number(row.lat).toFixed(5)}, ${Number(row.lon).toFixed(5)}${accuracy}${live}`;
}
