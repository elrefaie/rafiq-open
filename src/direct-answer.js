function plain(text) {
  return String(text || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .toLowerCase();
}

// A narrow check for the reported failure, not a judge of factual accuracy.
// Never retry a real answer, a useful clarifying question, or a social greeting.
export function needsDirectAnswer(question, answer) {
  const request = plain(question);
  const substantial = /\b(?:what|which|where|when|why|how)\b/u;
  if (!substantial.test(request)) return false;
  const reply = plain(answer);
  const generic = /(?:how can i help(?: you)?)/u;
  const greetingOnly = /^(?:[\s\p{P}])*(?:hello|hi|good morning|good evening)(?:[,]\s+[\p{L}]+)?(?:[\s\p{P}\p{Emoji_Presentation}])*$/u;
  if (greetingOnly.test(reply)) return true;
  // Do not discard a message that starts with a generic offer but goes on to
  // answer the request. Look only at an otherwise generic greeting/offer.
  const rest = reply.replace(/^(?:hello|hi|good morning|good evening)[\s\p{P}\p{Emoji_Presentation}]*/u, '')
    .replace(generic, '').replace(/(?:today)/gu, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
  return generic.test(reply) && !rest;
}
