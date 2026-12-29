// The real change log: the latest improvements the loop actually made (branch, PR, merge, deploy).
// This tool lets Rafiq answer "what have you improved?" from the record, not from imagination.
import { query } from '../db.js';
import { formatLocalFull } from '../time.js';
import { config } from '../config.js';

const DONE = ['verified', 'deployed', 'merged_waiting'];
const LABELS = {
  verified: 'deployed and checked',
  deployed: 'deployed',
  merged_waiting: 'merged, waiting to deploy',
};

export async function changesTool(args = {}, user = null) {
  const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 12);
  const timezone = user?.timezone || config.timezone;
  const { rows } = await query(
    `SELECT id, summary, status, pr_number, pr_url, created_at
       FROM self_edits
      WHERE status = ANY($1) AND ($2::int IS NULL OR user_id = $2)
      ORDER BY id DESC LIMIT $3`,
    [DONE, user?.id ?? null, limit],
  );
  const total = await query('SELECT count(*)::int AS n FROM self_edits WHERE status = ANY($1)', [DONE]);
  if (!rows.length) {
    return { ok: true, count: 0, total: total.rows[0]?.n || 0, changes: [], text: 'There are no completed improvements in the log yet.' };
  }
  const changes = rows.map((row) => ({
    summary: row.summary || '',
    status: LABELS[row.status] || row.status,
    when: formatLocalFull(new Date(row.created_at), timezone),
    pr: row.pr_number ? `#${row.pr_number}` : null,
    url: row.pr_url || null,
  }));
  const text = changes
    .map((item) => `- ${item.when}: ${item.summary} (${item.status}${item.pr ? `, PR ${item.pr}` : ''})`)
    .join('\n');
  return { ok: true, count: changes.length, total: total.rows[0]?.n || changes.length, changes, text };
}
