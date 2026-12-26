// معرفة الأشخاص: «مين فلان؟» و«إيه حكايته؟» و«إزاي أكلمه؟».
// البيانات دي خاصة بصاحب الحساب، والأداة اللي بتقراها للمالك بس.
import { query } from './db.js';
import { logger } from './logger.js';

const MAX_MATCHES = 6;

// الأسماء في الكونتاكتس مكتوبة لاتيني، والمالك بيسأل عربي. الخريطة دي بتوصل
// الاسم العربي باللاتيني (أول اسم) عشان «محمود فودة» يلاقي «Mahmoud Fouda».
const AR_TO_LATIN = {
  'احمد': 'ahmed', 'محمد': 'mohamed', 'محمود': 'mahmoud', 'مصطفي': 'mostafa', 'مصطفى': 'mostafa',
  'عمر': 'omar', 'علي': 'ali', 'حسن': 'hassan', 'حسين': 'hussen', 'ابراهيم': 'ibrahem',
  'كريم': 'karim', 'شريف': 'sherif', 'هشام': 'hesham', 'خالد': 'khaled', 'سيف': 'seif',
  'وليد': 'waleed', 'ماجد': 'maged', 'حازم': 'hazem', 'كمال': 'kamal', 'صلاح': 'salah',
  'عادل': 'adel', 'اسامه': 'osama', 'اسامه': 'osama', 'ابو': 'abo', 'عبده': 'abdo',
  'عبدالرحمن': 'abdelrahman', 'عبد الرحمن': 'abdelrahman', 'عبدالكريم': 'abdelkareim',
  'عبد الكريم': 'abdelkareim', 'باسم': 'bassem', 'باسل': 'basel', 'حسام': 'hossam',
  'علاء': 'alaa', 'ادهم': 'adham', 'منه': 'menna', 'منة': 'menna', 'نادين': 'nadia',
  'نادية': 'nadia', 'ندي': 'nada', 'ندى': 'nada', 'رحمة': 'rahma', 'سلمي': 'salma',
  'سلمى': 'salma', 'شيماء': 'shaimaa', 'هدير': 'hadeer', 'اسراء': 'esraa', 'إسراء': 'esraa',
  'فاطمة': 'fatma', 'فاطمه': 'fatma', 'ايه': 'aya', 'آية': 'aya', 'اية': 'aya',
  'ملك': 'malek', 'مؤمن': 'moumen', 'مومن': 'moumen', 'مغاوري': 'maghawry',
  'فودة': 'fouda', 'فوده': 'fouda', 'داود': 'dawoud', 'داوود': 'dawoud',
  'المصري': 'elmasry', 'مصري': 'masry', 'حسن': 'hassan', 'نيشه': 'nishe', 'نيشة': 'nishe',
};

function norm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}+ ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

// كلمات البحث باللاتيني: العربي بيتحوّل من الخريطة، واللاتيني بيتصفّى.
function queryWords(term) {
  const words = norm(term).split(' ').filter(Boolean);
  const out = [];
  for (const word of words) {
    out.push(word);
    const mapped = AR_TO_LATIN[word];
    if (mapped) out.push(mapped);
  }
  return out;
}

function matchesName(nameNorm, words) {
  if (!words.length) return 0;
  let best = 0;
  for (const word of words) {
    if (word.length < 2) continue;
    const tokens = nameNorm.split(' ');
    for (const token of tokens) {
      if (token === word) best = Math.max(best, 70);
      else if (token.startsWith(word) && word.length >= 3) best = Math.max(best, 55);
      else if (word.length >= 4 && token.includes(word)) best = Math.max(best, 45);
    }
  }
  // كل كلمات السؤال لازم تتلاقي عشان نعتبره مطابقة كاملة
  const hits = words.filter((word) => word.length >= 3 && nameNorm.includes(word)).length;
  const needed = words.filter((word) => word.length >= 3).length;
  if (needed && hits >= needed) best = Math.max(best, 85);
  return best;
}

// بيدور بالاسم (عربي أو لاتيني، كامل أو جزء) أو بالرقم، وبيرجّع كل الاحتمالات
// عشان الموديل يسأل «أنهي فلان؟» بدل ما يختار لوحده.
export async function findPeople(userId, term) {
  const words = queryWords(term);
  const phone = digits(term);
  if (!words.length && phone.length < 4) return [];

  const { rows } = await query(
    `SELECT name, phone, who, relation, traits, notes, verdict, last_contact, style, bucket
       FROM people WHERE user_id = $1 ORDER BY id`,
    [userId],
  );

  const scored = [];
  for (const row of rows) {
    const nameNorm = norm(row.name);
    let score = matchesName(nameNorm, words);
    if (phone.length >= 6) {
      const rowPhone = digits(row.phone);
      if (rowPhone.includes(phone)) score = Math.max(score, 90);
    }
    if (score > 0) scored.push({ score, row });
  }

  scored.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
  return scored.slice(0, MAX_MATCHES).map((entry) => entry.row);
}

export async function whoIs(userId, term) {
  const matches = await findPeople(userId, term);
  if (!matches.length) {
    const { rows } = await query('SELECT count(*)::int AS c FROM people WHERE user_id = $1', [userId]);
    return {
      ok: true,
      found: false,
      total_known: rows[0]?.c || 0,
      message: 'مفيش حد بالاسم ده في معرفتي. لو المالك عرّفني عليه بعد كده هبقى أعرفه.',
    };
  }
  const shaped = matches.map((row) => ({
    name: row.name,
    phone: row.phone || null,
    who: row.who || 'معلومات قليلة',
    relation: row.relation || null,
    traits: row.traits || null,
    notes: row.notes || null,
    verdict: row.verdict || null,
    last_contact: row.last_contact || null,
    style: row.style || null,
    bucket: row.bucket || null,
  }));
  logger.info('who_is lookup', { source: 'tools.who_is', matches: shaped.length, term_len: String(term || '').length });
  return {
    ok: true,
    found: true,
    count: shaped.length,
    ambiguous: shaped.length > 1,
    ask: shaped.length > 1 ? 'فيه أكتر من واحد بالاسم ده — اسأل المالك «أنهي فلان؟» واذكر الاحتمالات.' : null,
    people: shaped,
  };
}

export async function peopleCount(userId) {
  try {
    const { rows } = await query('SELECT count(*)::int AS c FROM people WHERE user_id = $1', [userId]);
    return rows[0]?.c || 0;
  } catch {
    return 0;
  }
}
