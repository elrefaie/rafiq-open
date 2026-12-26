import { whoIs } from '../people.js';

// أداة معرفة الأشخاص: للمالك بس، لأنها بتقرا كونتاكتس المالك وملاحظاته عنهم.
export async function whoIsTool(args = {}, ctx = {}) {
  if (ctx?.role !== 'owner') return { ok: false, error: 'معرفة الأشخاص متاحة لصاحب الحساب بس.' };
  const term = String(args.name || args.person || args.query || '').trim();
  if (!term) return { ok: false, error: 'محتاج اسم الشخص أو رقمه.' };
  return whoIs(ctx.id, term);
}
