// هوية صاحب الحساب: الأسماء اللي بتشير لنفس الشخص في تفريغ الاجتماعات.
// المالك بيتكلم عن نفسه باسمه أو بلقبه، ولازم التطبيق يفهم إن دول نفس الشخص.
import { config } from './config.js';

// تطبيع عربي: نشيل التشكيل، نوحّد الألف والياء والتاء المربوطة، ونشيل المسافات الزيادة.
export function normalizeName(value) {
  return String(value || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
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

// وصف مختصر للموديل: مين صاحب الاجتماع وإزاي يكتب التزاماته.
export function ownerIdentityHint() {
  const aliases = config.ownerAliases || [];
  return `صاحب الاجتماع هو ${config.ownerName} (بيتنادى كمان: ${aliases.join('، ')}). أي متحدث مؤكد إنه هو، التزاماته بتتكتب بصيغة «أنت» مش كشخص غريب.`;
}
