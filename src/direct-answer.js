function plain(text) {
  return String(text || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').toLowerCase();
}

// A narrow check for the reported failure, not a judge of factual accuracy.
// Never retry a real answer, a useful clarifying question, or a social greeting.
export function needsDirectAnswer(question, answer) {
  const request = plain(question);
  const substantial = /(?:^|\s)(?:ايه|فين|ازاي|ليه|امتي|كام|ماذا|اين|كيف|لماذا|متي|كم)(?=\s|[؟?!.,،]|$)|\b(?:what|which|where|when|why|how)\b/u;
  if (!substantial.test(request)) return false;
  const reply = plain(answer);
  const generic = /(?:اقدر اساعدك بايه|كيف يمكنني مساعدتك|كيف اقدر اساعدك|تحب اساعدك ازاي|how can i help(?: you)?|أمرني|امرني)/u;
  const greetingOnly = /^(?:[\s\p{P}])*(?:صباح النور|مساء النور|اهلا(?: وسهلا)?|وعليكم السلام|hello|hi|good morning|good evening)(?:(?:\s+يا\s+[^\s\p{P}]+)|(?:[,،]\s+[\p{L}]+))?(?:[\s\p{P}\p{Emoji_Presentation}])*$/u;
  if (greetingOnly.test(reply)) return true;
  // Do not discard a message that starts with a generic offer but goes on to
  // answer the request. Look only at an otherwise generic greeting/offer.
  const rest = reply.replace(/^(?:صباح النور|مساء النور|اهلا(?: وسهلا)?|وعليكم السلام|hello|hi|good morning|good evening)(?:\s+يا\s+[^\s\p{P}]+)?[\s\p{P}\p{Emoji_Presentation}]*/u, '')
    .replace(generic, '').replace(/(?:النهارده|النهاردة|اليوم|today)/gu, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
  return generic.test(reply) && !rest;
}
