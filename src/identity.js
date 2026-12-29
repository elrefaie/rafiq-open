// The account owner's identity: the names that point at the same person in a meeting transcript.
// The owner refers to themselves by name or nickname, and the app has to understand these are the
// same person.
import { config } from './config.js';

// Normalization: drop diacritics, strip extra spaces.
export function normalizeName(value) {
  return String(value || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function ownerAliases() {
  return (config.ownerAliases || []).map(normalizeName).filter(Boolean);
}

export function isOwnerName(name) {
  const n = normalizeName(name);
  if (!n) return false;
  return ownerAliases().includes(n);
}

// A short description for the model: who the meeting owner is and how to write their commitments.
export function ownerIdentityHint() {
  const aliases = config.ownerAliases || [];
  return `The meeting owner is ${config.ownerName} (also known as: ${aliases.join(', ')}). Any speaker confirmed to be them has their commitments written as "you", not as an outside person.`;
}
