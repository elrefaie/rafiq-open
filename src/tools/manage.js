// أداة الإدارة: عرض/تعديل/إلغاء التذكيرات والملاحظات في أداة واحدة.
// الإلغاء والحذف بيمرّوا على زرار تأكيد زي المصاريف بالظبط، ومفيش حاجة بتتمسح
// قبل ما المستخدم يدوس. كل الاستعلامات بتتفلتر بـuser_id بتاع صاحب الشات.
import { config } from '../config.js';
import {
  cancelReminder,
  deleteNote,
  editNote,
  editReminder,
  findNote,
  findReminder,
  formatManageList,
  listNotes,
  listReminders,
} from '../manage.js';
import { sendButtons } from '../telegram-api.js';
import { formatLocalFull } from '../time.js';

function kindOf(value) {
  const kind = String(value || 'all').toLowerCase();
  return ['reminder', 'note', 'all'].includes(kind) ? kind : 'all';
}

export async function manageTool(args = {}, user = {}) {
  const action = String(args.action || 'list').toLowerCase();
  const kind = kindOf(args.kind);
  const tz = user.timezone || config.timezone;

  if (action === 'list') {
    const reminders = kind === 'note' ? [] : await listReminders(user.id);
    const notes = kind === 'reminder' ? [] : await listNotes(user.id);
    return {
      ok: true,
      reminders: reminders.map((row) => ({
        id: row.id,
        text: row.text,
        due_at_local: formatLocalFull(new Date(row.due_at), tz),
      })),
      notes: notes.map((row) => ({ id: row.id, title: row.title, tags: row.tags })),
      text: formatManageList({ reminders, notes, tz }),
    };
  }

  const id = Number(args.id);
  if (!Number.isFinite(id) || id <= 0) {
    return { ok: false, error: 'محتاج رقم التذكير أو الملاحظة (اللي بين القوسين المربعين في القائمة).' };
  }

  if (action === 'edit') {
    if (kind === 'note') {
      const edited = await editNote(user.id, id, { title: args.title, body: args.body, tags: args.tags });
      if (!edited.ok) return edited;
      return { ok: true, note: edited.note, text: `عدّلت الملاحظة [${edited.note.id}]: ${edited.note.title}` };
    }
    const edited = await editReminder(user.id, id, { text: args.text, when: args.when, tz });
    if (!edited.ok) return edited;
    return {
      ok: true,
      reminder: edited.reminder,
      text: `عدّلت التذكير [${edited.reminder.id}]: ${edited.reminder.text} — ${edited.due_at_local}`,
    };
  }

  if (action === 'cancel') {
    const chatId = user.chat_id;
    if (!chatId) return { ok: false, error: 'مفيش شات مربوط بالمستخدم.' };

    // بنتأكد إن الحاجة موجودة وملكه قبل ما نبعت الزرار أصلًا.
    if (kind === 'note') {
      const note = await findNote(user.id, id);
      if (!note) return { ok: false, error: 'مفيش ملاحظة بالرقم ده عندك.' };
      await sendButtons(chatId, `متأكد إنك عايز تمسح الملاحظة دي؟\n\n[${note.id}] ${note.title}`, [
        [
          { text: '✅ أيوه امسحها', callback_data: `mg:del:note:${note.id}` },
          { text: '❌ لا سيبها', callback_data: `mg:no:note:${note.id}` },
        ],
      ]);
      return {
        ok: true,
        pending_confirm: true,
        text: `بعتلتك زرار تأكيد على مسح الملاحظة [${note.id}]. مش هتتمسح غير لما تدوس.`,
      };
    }

    const reminder = await findReminder(user.id, id);
    if (!reminder) return { ok: false, error: 'مفيش تذكير بالرقم ده عندك.' };
    if (reminder.status !== 'pending') return { ok: false, error: 'التذكير ده مش منتظر أصلًا.' };
    await sendButtons(
      chatId,
      `متأكد إنك عايز تلغي التذكير ده؟\n\n[${reminder.id}] ${reminder.text} — ${formatLocalFull(new Date(reminder.due_at), tz)}`,
      [
        [
          { text: '✅ أيوه الغيه', callback_data: `mg:del:reminder:${reminder.id}` },
          { text: '❌ لا سيبه', callback_data: `mg:no:reminder:${reminder.id}` },
        ],
      ],
    );
    return {
      ok: true,
      pending_confirm: true,
      text: `بعتلتك زرار تأكيد على إلغاء التذكير [${reminder.id}]. هيفضل زي ما هو لحد ما تدوس.`,
    };
  }

  return { ok: false, error: 'action لازم تكون list أو edit أو cancel.' };
}

export { cancelReminder, deleteNote };
