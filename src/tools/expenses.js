// أداة المصاريف: بتسجّل المصروف كمسودة وتبعت زرار تأكيد على تليجرام،
// أو بتطلع تقرير شهري بالفئات.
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
  if (!amount) return { ok: false, error: 'المبلغ مش واضح. قول مثلًا: صرفت ٢٥٠ بنزين' };

  // التاريخ ممكن ييجي من صورة إيصال؛ لو مش موجود بنستخدم النهاردة.
  const spentAt = /^\d{4}-\d{2}-\d{2}$/.test(String(args.spent_at || '')) ? String(args.spent_at) : null;
  const expense = await addPending(user.id, {
    amount,
    category: args.category,
    note: args.note || '',
    spentAt,
  });

  const chatId = user.chat_id;
  if (!chatId) return { ok: false, error: 'مفيش شات مربوط بالمستخدم.' };

  // الزرار قبل أي حفظ: التأكيد بيحولها من pending لـconfirmed.
  await sendButtons(chatId, formatDraft(expense), [
    [
      { text: '✅ أيوه سجّلها', callback_data: `exp:ok:${expense.id}` },
      { text: '❌ الغيها', callback_data: `exp:no:${expense.id}` },
    ],
  ]);

  // لو الفئة مش واضحة، بنسأله «ده مصروف إيه؟» وبنبعت الفئات اللي بيستخدمها
  // أكتر كأزرار، فالتصنيف بيتبني من التكرار مش من تخمين.
  if (expense.category === 'تاني') {
    const used = await topCategories(user.id, 4);
    const picks = [...new Set([...used.map((r) => r.category), ...CATEGORIES])].slice(0, 6);
    const rows = [];
    for (let i = 0; i < picks.length; i += 3) {
      rows.push(picks.slice(i, i + 3).map((c) => ({ text: c, callback_data: `expcat:${expense.id}:${c}` })));
    }
    await sendButtons(chatId, 'ده مصروف إيه؟', rows);
  }

  return {
    ok: true,
    id: expense.id,
    amount: expense.amount,
    category: expense.category,
    text: `سجّلت مسودة مصروف ${expense.amount} جنيه (${expense.category}) وبعتلته زرار تأكيد. متحفظة نهائيًا غير لما يأكد.`,
  };
}
