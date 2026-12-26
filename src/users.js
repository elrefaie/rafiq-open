// المستخدمين: دلوقتي مالك واحد بس. الجدول والـ user_id على الرسائل والملاحظات
// والتذكيرات موجودين من الأول، فأي حد ييجي بعدين بيكود دعوة بياخد صف لوحده
// من غير أي إعادة كتابة.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

const COLUMNS =
  'id, chat_id, display_name, role, status, invite_code, timezone, lang, theme, last_summary_day::text AS last_summary_day, created_at, last_seen_at';

export async function findUserByChat(chatId) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users WHERE chat_id = $1`, [String(chatId)]);
  return rows[0] || null;
}

export async function findUserById(id) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function ownerUser() {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users WHERE role = 'owner' LIMIT 1`);
  return rows[0] || null;
}

export async function activeUsers() {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM users WHERE status = 'active' AND chat_id IS NOT NULL ORDER BY id`,
  );
  return rows;
}

export async function createUser({
  chatId,
  displayName = null,
  role = 'member',
  status = 'active',
  inviteCode = null,
  timezone = config.timezone,
}) {
  try {
    const { rows } = await query(
      `INSERT INTO users (chat_id, display_name, role, status, invite_code, timezone)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLUMNS}`,
      [String(chatId), displayName, role, status, inviteCode, timezone],
    );
    logger.info('user created', {
      source: 'users.create',
      user_id: rows[0].id,
      role,
      has_invite_code: Boolean(inviteCode),
    });
    return rows[0];
  } catch (err) {
    if (err.code === '23505') return findUserByChat(chatId); // اتسجل في نفس اللحظة
    throw err;
  }
}

// بيحدد صاحب الرسالة: موجود؟ مالك جديد؟ عضو بكود دعوة؟ ولا حاجة (بيتجاهل).
export async function resolveUser({ chatId, displayName = null, inviteCode = null }) {
  if (!chatId) return null;

  const existing = await findUserByChat(chatId);
  if (existing) {
    // الموقوف والملغي بنرجّعهم عشان الرد يقولهم إن الحساب مش شغال، مش نسكت.
    if (existing.status !== 'active') return existing;
    await query(
      'UPDATE users SET last_seen_at = now(), display_name = COALESCE(display_name, $2) WHERE id = $1',
      [existing.id, displayName],
    );
    return existing;
  }

  const owner = await ownerUser();
  if (!owner) return createUser({ chatId, displayName, role: 'owner' });

  if (inviteCode && config.telegram.inviteCodes.includes(inviteCode)) {
    const used = await query('SELECT 1 FROM users WHERE invite_code = $1', [inviteCode]);
    if (used.rowCount) return null; // الكود اتستخدم قبل كده
    return createUser({ chatId, displayName, role: 'member', inviteCode });
  }

  // أي حد جديد بيكلّم البوت من غير كود: بيتعمله حساب مستقل بحالة pending،
  // وبيتبعت للمالك إشعار عشان يفعّله من /web/admin. مفيش وصول قبل الموافقة.
  const created = await createUser({ chatId, displayName, role: 'member', status: 'pending' });
  return created ? { ...created, justCreated: true } : null;
}

// لو RF_OWNER_CHAT_ID متظبط، بنسجل المالك من الأول بدل ما نستنى أول /start.
export async function ensureOwnerFromConfig() {
  if (!config.telegram.ownerChatId) return ownerUser();
  const owner = await ownerUser();
  if (owner) return owner;
  return createUser({ chatId: config.telegram.ownerChatId, role: 'owner' });
}

// تفضيلات المستخدم (لغة/ثيم) — بتتغير من الشات أو من صفحة الويب، وبتتحفظ على حسابه.
export async function setPreferences(userId, { lang = null, theme = null } = {}) {
  const nextLang = lang === 'ar' || lang === 'en' ? lang : null;
  const nextTheme = theme === 'dark' || theme === 'light' ? theme : null;
  if (!nextLang && !nextTheme) return null;
  const { rows } = await query(
    `UPDATE users SET lang = COALESCE($2, lang), theme = COALESCE($3, theme)
      WHERE id = $1 RETURNING lang, theme`,
    [userId, nextLang, nextTheme],
  );
  return rows[0] || null;
}
