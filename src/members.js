// Members: the user list with their status, and the welcome message that reaches anyone who joins
// with an invite code. Suspending is not deleting: the data stays where it is and the user is locked
// out of signing in, and a soft delete (removed) blocks them for good without losing their history.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

export const MEMBER_STATUSES = ['active', 'pending', 'suspended', 'removed'];

export async function listMembers() {
  const { rows } = await query(
    `SELECT u.id, u.display_name, u.role, u.status, u.invite_code, u.created_at, u.last_seen_at,
            COALESCE(d.messages, 0) AS messages_today
       FROM users u
       LEFT JOIN usage_daily d
         ON d.user_id = u.id AND d.day = (now() AT TIME ZONE $1)::date
      ORDER BY u.id`,
    [config.timezone],
  );
  return rows;
}

export async function setMemberStatus(ownerId, memberId, status) {
  if (!MEMBER_STATUSES.includes(status)) return { ok: false, error: 'Unknown status.' };
  if (Number(memberId) === Number(ownerId)) {
    return { ok: false, error: 'You cannot change the status of your own account.' };
  }
  const { rows } = await query(
    `UPDATE users SET status = $1
      WHERE id = $2 AND role <> 'owner'
      RETURNING id, display_name, role, status`,
    [status, memberId],
  );
  const member = rows[0];
  if (!member) return { ok: false, error: 'There is no member with that id.' };
  logger.info('member status changed', {
    source: 'members.setStatus',
    member_id: member.id,
    status,
  });
  return { ok: true, member };
}

// First-time message: tells a new member what they have, without mentioning anything they cannot use.
export function welcomeMessage(user) {
  const name = user?.display_name ? ` ${user.display_name}` : '';
  return [
    `Hi${name} 👋`,
    'I am Rafiq, the owner\'s personal assistant. Your account here is separate: your notes, reminders and expenses are yours alone, and the owner does not see them.',
    '',
    'What I can do with you:',
    '• Reminders: "remind me tomorrow at 9am to renew the internet subscription".',
    '• Notes: "save a note about the meeting".',
    '• Expenses: "I spent 250 on fuel" - you get a confirmation button before it is saved, and a monthly report.',
    '• Managing: "show me my reminders and notes", and you can edit or cancel with confirmation buttons.',
    '• A daily summary if you want one.',
    '',
    'Send a message, a voice note or a photo and I will answer.',
  ].join('\n');
}
