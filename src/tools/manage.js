// The manage tool: list, edit and cancel reminders and notes in one tool.
// Cancel and delete go through a confirmation button exactly like expenses, and nothing is deleted
// before the user presses it. Every query is filtered by the chat owner's user_id.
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
    return { ok: false, error: 'The reminder or note id is needed (the number in square brackets in the list).' };
  }

  if (action === 'edit') {
    if (kind === 'note') {
      const edited = await editNote(user.id, id, { title: args.title, body: args.body, tags: args.tags });
      if (!edited.ok) return edited;
      return { ok: true, note: edited.note, text: `Edited the note [${edited.note.id}]: ${edited.note.title}` };
    }
    const edited = await editReminder(user.id, id, { text: args.text, when: args.when, tz });
    if (!edited.ok) return edited;
    return {
      ok: true,
      reminder: edited.reminder,
      text: `Edited the reminder [${edited.reminder.id}]: ${edited.reminder.text} - ${edited.due_at_local}`,
    };
  }

  if (action === 'cancel') {
    const chatId = user.chat_id;
    if (!chatId) return { ok: false, error: 'No chat is linked to that user.' };

    // The item is checked to exist and belong to them before the button is even sent.
    if (kind === 'note') {
      const note = await findNote(user.id, id);
      if (!note) return { ok: false, error: 'There is no note with that id on your account.' };
      await sendButtons(chatId, `Are you sure you want to delete this note?\n\n[${note.id}] ${note.title}`, [
        [
          { text: '✅ Yes, delete it', callback_data: `mg:del:note:${note.id}` },
          { text: '❌ No, keep it', callback_data: `mg:no:note:${note.id}` },
        ],
      ]);
      return {
        ok: true,
        pending_confirm: true,
        text: `A confirmation button to delete the note [${note.id}] has been sent. Nothing is deleted until you press it.`,
      };
    }

    const reminder = await findReminder(user.id, id);
    if (!reminder) return { ok: false, error: 'There is no reminder with that id on your account.' };
    if (reminder.status !== 'pending') return { ok: false, error: 'That reminder is not pending anyway.' };
    await sendButtons(
      chatId,
      `Are you sure you want to cancel this reminder?\n\n[${reminder.id}] ${reminder.text} - ${formatLocalFull(new Date(reminder.due_at), tz)}`,
      [
        [
          { text: '✅ Yes, cancel it', callback_data: `mg:del:reminder:${reminder.id}` },
          { text: '❌ No, keep it', callback_data: `mg:no:reminder:${reminder.id}` },
        ],
      ],
    );
    return {
      ok: true,
      pending_confirm: true,
      text: `A confirmation button to cancel the reminder [${reminder.id}] has been sent. It stays as it is until you press it.`,
    };
  }

  return { ok: false, error: 'action must be list, edit or cancel.' };
}

export { cancelReminder, deleteNote };
