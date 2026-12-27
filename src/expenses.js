// Expenses: "spent 250 on fuel" is recorded in the expenses table, but not straight away:
// it is recorded as pending, Rafiq sends a confirm button, and if the user confirms it becomes confirmed.
// That way, if the model read the amount or the category wrong, nothing wrong is saved.
import { query } from './db.js';

export const CATEGORIES = [
  'fuel',
  'transport',
  'food',
  'bills',
  'maintenance',
  'shopping',
  'health',
  'education',
  'entertainment',
  'work',
  'transfers',
  'other',
];

export function normalizeCategory(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'other';
  const hit = CATEGORIES.find((c) => c === raw || raw.includes(c));
  return hit || raw.slice(0, 40);
}

// The amount: digits with an optional decimal part.
export function parseAmount(value) {
  const raw = String(value ?? '')
    
    .replace(/[,\s]/g, '')
    .replace(/[^\d.]/g, '');
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount * 100) / 100;
}

export async function addPending(userId, { amount, category, note = '', spentAt = null }) {
  const { rows } = await query(
    `INSERT INTO expenses (user_id, amount, category, note, spent_at, status)
     VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), 'pending')
     RETURNING id, amount, category, note, spent_at, status`,
    [userId, amount, normalizeCategory(category), String(note || '').slice(0, 200), spentAt],
  );
  return rows[0];
}

export async function setStatus(userId, id, status) {
  const { rows } = await query(
    `UPDATE expenses SET status = $3, confirmed_at = CASE WHEN $3 = 'confirmed' THEN now() ELSE confirmed_at END
      WHERE id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING id, amount, category, note, spent_at, status`,
    [id, userId, status],
  );
  return rows[0] || null;
}

export function formatDraft(expense) {
  const note = expense.note ? ` (${expense.note})` : '';
  return [
    'Recorded like this, confirm?',
    `Amount: ${expense.amount} EGP`,
    `Category: ${expense.category}${note}`,
    'If anything is wrong, fix it with the buttons below.',
  ].join('\n');
}

// The current month as YYYY-MM in the service timezone (Africa/Cairo).
export function currentMonth(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// The month name: 2026-12 becomes December 2026 so it reads clearly in the interface and the messages.
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function monthLabel(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return month || '';
  const name = MONTH_NAMES[Number(match[2]) - 1];
  if (!name) return month;
  const year = match[1];
  return `${name} ${year}`;
}

export async function monthlyReport(userId, month = null) {
  // month as YYYY-MM, and when it is missing we use the current month.
  const { rows } = await query(
    `SELECT to_char(spent_at, 'YYYY-MM') AS month,
            category,
            sum(amount)::numeric(12,2) AS total,
            count(*)::int AS count
       FROM expenses
      WHERE user_id = $1
        AND status = 'confirmed'
        AND spent_at >= COALESCE($2::date, date_trunc('month', CURRENT_DATE)::date)
        AND spent_at < COALESCE($2::date, date_trunc('month', CURRENT_DATE)::date) + interval '1 month'
      GROUP BY 1, 2
      ORDER BY total DESC`,
    [userId, month ? `${month}-01` : null],
  );
  const total = rows.reduce((sum, row) => sum + Number(row.total), 0);
  // With no rows there is no month in the result, and the month card in the interface came out empty.
  // We return the requested month or the current one so the card reads clearly at a glance.
  const monthIso = rows[0]?.month || month || currentMonth();
  return {
    month: monthLabel(monthIso),
    monthIso,
    rows,
    total: Math.round(total * 100) / 100,
  };
}

export function formatReport(report) {
  if (!report.rows.length) return `No confirmed expenses in ${report.month || 'this month'} yet.`;
  const lines = [`Expenses for ${report.month}:`, ''];
  for (const row of report.rows) {
    lines.push(`• ${row.category}: ${row.total} EGP (${row.count})`);
  }
  lines.push('', `Total: ${report.total} EGP`);
  return lines.join('\n');
}

// The category changes while the draft is still pending: used when Rafiq asks what kind of expense it is.
export async function setCategory(userId, id, category) {
  const { rows } = await query(
    `UPDATE expenses SET category = $3
      WHERE id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING id, amount, category, note, spent_at, status`,
    [id, userId, normalizeCategory(category)],
  );
  return rows[0] || null;
}

// The categories the user records most, so Rafiq can learn from repetition and suggest them.
export async function topCategories(userId, limit = 5) {
  const { rows } = await query(
    `SELECT category, count(*)::int AS uses
       FROM expenses
      WHERE user_id = $1 AND status = 'confirmed' AND category <> 'other'
      GROUP BY category
      ORDER BY uses DESC, category
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}
