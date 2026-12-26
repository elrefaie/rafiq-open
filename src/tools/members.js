// أداة الأعضاء: للمالك بس. بتعرض الأعضاء واستخدامهم النهاردة، وبتوقف عضو
// أو ترجّعه، وبتلغيه بعد زرار تأكيد (الحذف المنطقي بيمنعه من الدخول ويسيب تاريخه).
import { config } from '../config.js';
import { recentErrors } from '../db.js';
import { listMembers, setMemberStatus } from '../members.js';
import { sendButtons } from '../telegram-api.js';
import { usageReport } from '../usage.js';

function line(row) {
  const who = row.display_name || `#${row.id}`;
  const role = row.role === 'owner' ? 'مالك' : 'عضو';
  const status = { active: 'شغال', suspended: 'موقوف', removed: 'ملغي' }[row.status] || row.status;
  return `• [${row.id}] ${who} — ${role}، ${status}، رسايل النهاردة: ${row.messages_today}`;
}

export async function membersTool(args = {}, user = {}) {
  if (user.role !== 'owner') return { ok: false, error: 'الأداة دي للمالك بس.' };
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
      text: rows.length ? ['👥 الأعضاء:', ...rows.map(line)].join('\n') : 'مفيش أعضاء غيرك.',
    };
  }

  // المالك بيشوف استخدام كل واحد النهاردة من غير ما يفتح أي لوحة تحكم.
  if (action === 'usage') {
    const rows = await usageReport(config.timezone);
    const text = rows.length
      ? ['📊 استخدام النهاردة:', ...rows.map((row) => `• ${row.display_name || `#${row.id}`} (${row.role}): رسايل ${row.messages}، بحث ${row.searches}، صور ${row.images}، فيديو ${row.videos}، أخطاء ${row.errors_24h}`)].join('\n')
      : 'مفيش استخدام مسجل النهاردة.';
    return { ok: true, usage: rows, text };
  }

  if (action === 'errors') {
    const rows = await recentErrors(Number(args.limit) || 10);
    const text = rows.length
      ? ['⚠️ آخر الأخطاء:', ...rows.map((row) => `• ${row.source}: ${String(row.message).slice(0, 120)}${row.user_id ? ` (مستخدم ${row.user_id})` : ''}`)].join('\n')
      : 'مفيش أخطاء مسجلة.';
    return { ok: true, errors: rows, text };
  }

  const id = Number(args.id);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'محتاج رقم العضو من القائمة.' };

  if (action === 'suspend' || action === 'activate') {
    const status = action === 'suspend' ? 'suspended' : 'active';
    const result = await setMemberStatus(user.id, id, status);
    if (!result.ok) return result;
    return {
      ok: true,
      member: result.member,
      text: action === 'suspend'
        ? `وقفت ${result.member.display_name || `#${id}`} — مش هيقدر يبعت لحد ما ترجّعه.`
        : `رجّعت ${result.member.display_name || `#${id}`} — يقدر يبعت تاني.`,
    };
  }

  if (action === 'remove') {
    const chatId = user.chat_id;
    if (!chatId) return { ok: false, error: 'مفيش شات مربوط بالمستخدم.' };
    const rows = await listMembers();
    const target = rows.find((row) => Number(row.id) === id);
    if (!target) return { ok: false, error: 'مفيش عضو بالرقم ده.' };
    if (target.role === 'owner') return { ok: false, error: 'مش هينفع تلغي حساب المالك.' };
    await sendButtons(
      chatId,
      `متأكد إنك عايز تلغي ${target.display_name || `#${id}`}؟ هيتقفل ومش هيقدر يدخل، وبياناته بتفضل محفوظة.`,
      [
        [
          { text: '✅ أيوه الغيه', callback_data: `mb:rm:${id}` },
          { text: '❌ لا سيبه', callback_data: `mb:no:${id}` },
        ],
      ],
    );
    return {
      ok: true,
      pending_confirm: true,
      text: `بعتلتك زرار تأكيد على إلغاء ${target.display_name || `#${id}`}. مش هيتنفذ غير لما تدوس.`,
    };
  }

  return { ok: false, error: 'action لازم تكون list أو suspend أو activate أو remove.' };
}
