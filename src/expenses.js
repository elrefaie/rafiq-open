// المصاريف: «صرفت ٢٥٠ بنزين» بتتسجل في جدول expenses، بس مش على طول:
// بتتسجل بحالة pending، ورفيق بيبعت زرار تأكيد، ولو المستخدم أكّد بتبقى confirmed.
// كده لو الموديل فهم المبلغ أو الفئة غلط، مفيش حاجة غلط بتتحفظ.
import { query } from './db.js';

export const CATEGORIES = [
  'بنزين',
  'مواصلات',
  'أكل',
  'فواتير',
  'صيانة',
  'تسوق',
  'صحة',
  'تعليم',
  'ترفيه',
  'شغل',
  'تحويلات',
  'تاني',
];

export function normalizeCategory(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'تاني';
  const hit = CATEGORIES.find((c) => c === raw || raw.includes(c));
  return hit || raw.slice(0, 40);
}

// المبلغ: أرقام إنجليزي أو عربي، ونقبل كسور.
export function parseAmount(value) {
  const raw = String(value ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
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
    'سجّلتها كده، أكّد؟',
    `المبلغ: ${expense.amount} جنيه`,
    `الفئة: ${expense.category}${note}`,
    'لو حاجة منهم غلط، عدّلها من الزرار اللي تحت.',
  ].join('\n');
}

// الشهر الحالي بصيغة YYYY-MM بتوقيت الخدمة (أفريقيا/القاهرة).
export function currentMonth(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// اسم الشهر بالعربي: «2026-12» تبقى «ديسمبر ٢٠٢٦» عشان تبان مفهومة في الواجهة والرسايل.
const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

export function monthLabel(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return month || '';
  const name = MONTH_NAMES[Number(match[2]) - 1];
  if (!name) return month;
  const year = match[1].replace(/\d/g, (digit) => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]);
  return `${name} ${year}`;
}

export async function monthlyReport(userId, month = null) {
  // month بصيغة YYYY-MM، ولو مش موجود بنستخدم الشهر الحالي.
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
  // من غير صفوف مفيش شهر في النتيجة، وكارت «الشهر» في الواجهة كان بيطلع فاضي.
  // بنرجع الشهر المطلوب أو الشهر الحالي عشان الكارت يبقى مفهوم من أول نظرة.
  const monthIso = rows[0]?.month || month || currentMonth();
  return {
    month: monthLabel(monthIso),
    monthIso,
    rows,
    total: Math.round(total * 100) / 100,
  };
}

export function formatReport(report) {
  if (!report.rows.length) return `مفيش مصاريف مؤكدة في ${report.month || 'الشهر ده'} لسه.`;
  const lines = [`مصاريف ${report.month}:`, ''];
  for (const row of report.rows) {
    lines.push(`• ${row.category}: ${row.total} جنيه (${row.count})`);
  }
  lines.push('', `الإجمالي: ${report.total} جنيه`);
  return lines.join('\n');
}

// الفئة بتتغير والمسودة لسه pending: بنستخدمها لما رفيق يسأل «ده مصروف إيه؟».
export async function setCategory(userId, id, category) {
  const { rows } = await query(
    `UPDATE expenses SET category = $3
      WHERE id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING id, amount, category, note, spent_at, status`,
    [id, userId, normalizeCategory(category)],
  );
  return rows[0] || null;
}

// أكثر الفئات اللي المستخدم بيسجل بيها، عشان رفيق يتعلم من التكرار ويرشحها.
export async function topCategories(userId, limit = 5) {
  const { rows } = await query(
    `SELECT category, count(*)::int AS uses
       FROM expenses
      WHERE user_id = $1 AND status = 'confirmed' AND category <> 'تاني'
      GROUP BY category
      ORDER BY uses DESC, category
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}
