// A fitting reaction for every message. Telegram accepts only a fixed set of emoji, so the choice
// comes from the allowed catalog by content type, and it rotates between a few options so the same
// emoji is not on every message.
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

// The order matters: good news and bad news come before a general question, so "did it go through?" gets a celebration.
const PATTERNS = [
  ['good', /(great|done|success|shipped|works|fixed|finished|arrived|nice)/iu],
  ['bad', /(bad|broken|late|failed|wrong|problem|issue|stuck|cannot)/iu],
  ['thanks', /(thanks|thank you|appreciate|cheers)/iu],
  ['greeting', /(hello|\bhi\b|\bhey\b|good morning|good evening)/iu],
  ['money', /(salary|expense|price|budget|cost|paid|invoice)/iu],
  ['task', /(remind|add|book|schedule)/iu],
  ['question', /(\?|\bwhat\b|\bwhere\b|\bwhen\b|\bwhy\b|\bhow\b|\bwhich\b|\bwho\b)/iu],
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

// The same message always gets the same reaction, and different messages get different choices.
export function pickReaction({ text = '', kind = 'text', id = 0 } = {}) {
  const category = reactionCategory(text, kind);
  const list = CATALOG[category] || CATALOG.plain;
  const seed = hash(`${id}|${String(text).slice(0, 80)}|${category}`);
  return { emoji: list[seed % list.length], category };
}
