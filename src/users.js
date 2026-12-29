// Users: one owner for now. The table and the user_id on messages, notes and reminders exist from
// the start, so anyone who arrives later with an invite code gets their own row without any rewrite.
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
    if (err.code === '23505') return findUserByChat(chatId); // registered at the same moment
    throw err;
  }
}

// Works out who the message is from: existing, a new owner, a member with an invite code, or nothing (ignored).
export async function resolveUser({ chatId, displayName = null, inviteCode = null }) {
  if (!chatId) return null;

  const existing = await findUserByChat(chatId);
  if (existing) {
    // Suspended and removed users are returned so the reply can tell them the account is not active, not silence.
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
    if (used.rowCount) return null; // the code was already used
    return createUser({ chatId, displayName, role: 'member', inviteCode });
  }

  // Anyone new who messages the bot without a code: they get their own account in pending status,
  // and the owner gets a notification so they can activate it from /web/admin. No access before approval.
  const created = await createUser({ chatId, displayName, role: 'member', status: 'pending' });
  return created ? { ...created, justCreated: true } : null;
}

// If RF_OWNER_CHAT_ID is set, the owner is registered up front instead of waiting for the first /start.
export async function ensureOwnerFromConfig() {
  if (!config.telegram.ownerChatId) return ownerUser();
  const owner = await ownerUser();
  if (owner) return owner;
  return createUser({ chatId: config.telegram.ownerChatId, role: 'owner' });
}

// User preferences (language/theme) - changed from the chat or from the web page, and saved on their account.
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
