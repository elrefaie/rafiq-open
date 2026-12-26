import { query } from '../db.js';
import { makeSlug, writeNoteFile } from '../notes.js';
import { indexChunk } from '../memory.js';

export async function notesTool(args, user) {
  const action = String(args?.action || '').toLowerCase();

  if (action === 'save') {
    const body = String(args?.body || '').trim();
    if (!body) return { ok: false, error: 'نص الملاحظة مطلوب.' };
    const title = String(args?.title || '').trim() || body.split('\n')[0].slice(0, 60);
    const rawTags = args?.tags;
    const tags = Array.isArray(rawTags)
      ? rawTags.map((t) => String(t).trim()).filter(Boolean)
      : String(rawTags || '')
          .split(/[,،]/)
          .map((t) => t.trim())
          .filter(Boolean);

    const slug = makeSlug(title);
    const { rows } = await query(
      'INSERT INTO notes (user_id, title, body, tags, slug) VALUES ($1,$2,$3,$4,$5) RETURNING id, title, body, tags, slug, created_at',
      [user.id, title, body, tags, slug],
    );
    const file = await writeNoteFile(rows[0]);
    // الملاحظة بتتفهرس للذاكرة الدلالية في الخلفية؛ لو pgvector مش متاح بتتخطى.
    indexChunk({
      userId: user.id,
      source: 'note',
      refId: String(rows[0].id),
      content: `${rows[0].title}\n${rows[0].body}`,
    }).catch(() => {});
    return {
      ok: true,
      note_id: rows[0].id,
      title: rows[0].title,
      tags: rows[0].tags,
      markdown_file: file,
      message: 'الملاحظة اتحفظت.',
    };
  }

  if (action === 'search') {
    const q = String(args?.query || '').trim();
    if (!q) return { ok: false, error: 'كلمة البحث مطلوبة.' };
    const like = `%${q}%`;
    const { rows } = await query(
      `SELECT id, title, body, tags, created_at
         FROM notes
        WHERE user_id = $2
          AND (title ILIKE $1 OR body ILIKE $1 OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE t ILIKE $1))
        ORDER BY created_at DESC
        LIMIT 8`,
      [like, user.id],
    );
    return {
      ok: true,
      count: rows.length,
      notes: rows.map((r) => ({
        id: r.id,
        title: r.title,
        tags: r.tags,
        created_at: r.created_at,
        body: r.body.length > 800 ? `${r.body.slice(0, 800)}…` : r.body,
      })),
      message: rows.length ? 'دي الملاحظات اللي لقيتها.' : 'مفيش ملاحظات مطابقة.',
    };
  }

  return { ok: false, error: 'action لازم تكون save أو search.' };
}
