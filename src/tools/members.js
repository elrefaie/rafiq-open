// The members tool: for the owner only. It lists members and their usage today, suspends or
// restores a member, and removes one after a confirmation button (a soft delete: they are locked
// out and their history stays).
import { config } from '../config.js';
import { recentErrors } from '../db.js';
import { listMembers, setMemberStatus } from '../members.js';
import { sendButtons } from '../telegram-api.js';
import { usageReport } from '../usage.js';

function line(row) {
  const who = row.display_name || `#${row.id}`;
  const role = row.role === 'owner' ? 'Owner' : 'Member';
  const status = { active: 'Active', suspended: 'Suspended', removed: 'Removed' }[row.status] || row.status;
  return `• [${row.id}] ${who} — ${role}, ${status}, messages today: ${row.messages_today}`;
}

export async function membersTool(args = {}, user = {}) {
  if (user.role !== 'owner') return { ok: false, error: 'This tool is for the owner only.' };
  const action = String(args.action || 'list').toLowerCase();

  if (action === 'list') {
    const rows = await listMembers();
    return {
      ok: true,
      members: rows.map((row) => ({
        id: row.id,
        display_name: row.display_name,
        role: row.role,
        status: row.status,
        messages_today: row.messages_today,
      })),
      text: rows.length ? ['👥 Members:', ...rows.map(line)].join('\n') : 'There are no members besides you.',
    };
  }

  // The owner sees everyone's usage today without opening any dashboard.
  if (action === 'usage') {
    const rows = await usageReport(config.timezone);
    const text = rows.length
      ? ['📊 Usage today:', ...rows.map((row) => `• ${row.display_name || `#${row.id}`} (${row.role}): ${row.messages} messages, ${row.searches} searches, ${row.images} images, ${row.videos} videos, ${row.errors_24h} errors`)].join('\n')
      : 'No usage recorded today.';
    return { ok: true, usage: rows, text };
  }

  if (action === 'errors') {
    const rows = await recentErrors(Number(args.limit) || 10);
    const text = rows.length
      ? ['⚠️ Latest errors:', ...rows.map((row) => `• ${row.source}: ${String(row.message).slice(0, 120)}${row.user_id ? ` (user ${row.user_id})` : ''}`)].join('\n')
      : 'No errors recorded.';
    return { ok: true, errors: rows, text };
  }

  const id = Number(args.id);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'The member id from the list is needed.' };

  if (action === 'suspend' || action === 'activate') {
    const status = action === 'suspend' ? 'suspended' : 'active';
    const result = await setMemberStatus(user.id, id, status);
    if (!result.ok) return result;
    return {
      ok: true,
      member: result.member,
      text: action === 'suspend'
        ? `Suspended ${result.member.display_name || `#${id}`} - they cannot send until you restore them.`
        : `Restored ${result.member.display_name || `#${id}`} - they can send again.`,
    };
  }

  if (action === 'remove') {
    const chatId = user.chat_id;
    if (!chatId) return { ok: false, error: 'No chat is linked to that user.' };
    const rows = await listMembers();
    const target = rows.find((row) => Number(row.id) === id);
    if (!target) return { ok: false, error: 'There is no member with that id.' };
    if (target.role === 'owner') return { ok: false, error: 'The owner account cannot be removed.' };
    await sendButtons(
      chatId,
      `Are you sure you want to remove ${target.display_name || `#${id}`}? They will be locked out and cannot sign in, and their data stays saved.`,
      [
        [
          { text: '✅ Yes, remove', callback_data: `mb:rm:${id}` },
          { text: '❌ No, keep', callback_data: `mb:no:${id}` },
        ],
      ],
    );
    return {
      ok: true,
      pending_confirm: true,
      text: `A confirmation button to remove ${target.display_name || `#${id}`} has been sent. Nothing happens until you press it.`,
    };
  }

  return { ok: false, error: 'action must be list, suspend, activate or remove.' };
}
