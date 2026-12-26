import { buildDailySummary } from '../summary.js';

export async function summaryTool(args, user) {
  const summary = await buildDailySummary(user);
  return { ok: true, ...summary };
}
