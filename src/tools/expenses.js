// The expenses tool: it records the expense as a draft and sends a confirmation button on Telegram,
// or produces a monthly report by category.
import { CATEGORIES, addPending, formatDraft, formatReport, monthlyReport, parseAmount, topCategories } from '../expenses.js';
import { sendButtons } from '../telegram-api.js';

export async function expenseTool(args = {}, user = {}) {
  const action = String(args.action || 'log').toLowerCase();

  if (action === 'report') {
    const month = args.month ? String(args.month).slice(0, 7) : null;
    const report = await monthlyReport(user.id, month);
    return { ok: true, month: report.month, total: report.total, text: formatReport(report) };
  }

  const amount = parseAmount(args.amount);
  if (!amount) return { ok: false, error: 'The amount is not clear. Say something like: spent 250 on fuel' };

  // The date may come from a receipt photo; if there is none, today is used.
  const spentAt = /^\d{4}-\d{2}-\d{2}$/.test(String(args.spent_at || '')) ? String(args.spent_at) : null;
  const expense = await addPending(user.id, {
    amount,
    category: args.category,
    note: args.note || '',
    spentAt,
  });

  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'No chat is linked to that user.' };

  // The button comes before any saving: confirming moves it from pending to confirmed.
  await sendButtons(chatId, formatDraft(expense), [
    [
      { text: '✅ Yes, save it', callback_data: `exp:ok:${expense.id}` },
      { text: '❌ Cancel it', callback_data: `exp:no:${expense.id}` },
    ],
  ]);

  // If the category is not clear, it asks "what kind of expense is this?" and sends the categories
  // they use most as buttons, so the classification is built from repetition, not a guess.
  if (expense.category === 'other') {
    const used = await topCategories(user.id, 4);
    const picks = [...new Set([...used.map((r) => r.category), ...CATEGORIES])].slice(0, 6);
    const rows = [];
    for (let i = 0; i < picks.length; i += 3) {
      rows.push(picks.slice(i, i + 3).map((c) => ({ text: c, callback_data: `expcat:${expense.id}:${c}` })));
    }
    await sendButtons(chatId, 'What kind of expense is this?', rows);
  }

  return {
    ok: true,
    id: expense.id,
    amount: expense.amount,
    category: expense.category,
    text: `Saved an expense draft of ${expense.amount} EGP (${expense.category}) and sent a confirmation button. It is not saved for good until you confirm.`,
  };
}
