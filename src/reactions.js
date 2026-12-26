// رياكشن مناسب لكل رسالة. تليجرام بيقبل مجموعة إيموجي محددة بس، فبنختار من
// الكتالوج المسموح حسب نوع المحتوى، وبنبدّل بين كام اختيار عشان مايبقاش نفس
// الإيموجي على كل رسالة.
const CATALOG = {
  voice: ['🤝', '👀'],
  photo: ['🤩', '👀'],
  file: ['👌', '👍'],
  place: ['👍', '👌'],
  good: ['🎉', '🔥', '👏'],
  bad: ['😢', '🙏'],
  thanks: ['❤', '🙏', '🔥'],
  greeting: ['🤝', '❤'],
  money: ['💯', '👍'],
  task: ['👍', '✍'],
  question: ['🤔', '🤨'],
  plain: ['👍', '👌', '💯'],
};

// الترتيب مهم: الخبر الحلو والزعل قبل سؤال عام، عشان «تم بنجاح؟» تاخد احتفال.
const PATTERNS = [
  ['good', /(مبروك|ألف مبروك|تم بنجاح|نجحت|نجح|اتحل|خلصنا|خلصت|وصل|تمام كده|great|done|success|shipped)/iu],
  ['bad', /(مشكلة|مش شغال|مش راضي|زعلان|متأخر|تأخر|فشل|غلط|خطأ|للأسف|مش قادر|bad|broken|late|failed|wrong)/iu],
  ['thanks', /(شكرا|شكرًا|تسلم|متشكر|برافو|جزاك|thanks|thank you|appreciate)/iu],
  ['greeting', /(صباح|مساء|السلام عليكم|أهلا|اهلا|hello|\bhi\b|good morning|good evening)/iu],
  ['money', /(جنيه|ج\.م|ريال|دولار|فلوس|مصروف|راتب|salary|expense|price|budget)/iu],
  ['task', /(فكرني|افتكرني|ذكرني|ضيف|احجز|remind|add|book)/iu],
  ['question', /(\?|؟|\bإيه\b|\bايه\b|فين|إزاي|ازاي|ليه|امتى|إمتى|كام|مين|هل|\bwhat\b|\bwhere\b|\bwhen\b|\bwhy\b|\bhow\b|\bwhich\b|\bwho\b)/iu],
];

function hash(value) {
  let result = 0;
  for (const char of String(value)) result = (result * 31 + char.codePointAt(0)) >>> 0;
  return result;
}

export function reactionCategory(text, kind = 'text') {
  if (CATALOG[kind]) return kind;
  const value = String(text || '');
  for (const [key, pattern] of PATTERNS) if (pattern.test(value)) return key;
  return 'plain';
}

// نفس الرسالة بتاخد نفس الرياكشن دايمًا، ورسايل مختلفة بتاخد اختيارات مختلفة.
export function pickReaction({ text = '', kind = 'text', id = 0 } = {}) {
  const category = reactionCategory(text, kind);
  const list = CATALOG[category] || CATALOG.plain;
  const seed = hash(`${id}|${String(text).slice(0, 80)}|${category}`);
  return { emoji: list[seed % list.length], category };
}
