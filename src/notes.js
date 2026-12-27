// Notes: Postgres is the source, and every note is also written as a Markdown file.
// The Markdown files are rewritten on every run, so if the server wipes them (hosting platforms do
// that without a volume) the database restores them.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

export function makeSlug(title) {
  const base =
    String(title)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'note';
  const stamp = new Date().toISOString().slice(0, 10);
  const hash = crypto
    .createHash('sha1')
    .update(`${title}:${Date.now()}:${Math.random()}`)
    .digest('hex')
    .slice(0, 6);
  return `${stamp}-${base}-${hash}`;
}

export function noteToMarkdown(note) {
  const tags = (note.tags || []).join(', ');
  const created = new Date(note.created_at).toISOString();
  return `---\nid: ${note.id}\ntitle: ${note.title}\ntags: [${tags}]\ncreated: ${created}\n---\n\n${note.body}\n`;
}

export async function writeNoteFile(note) {
  try {
    await fs.mkdir(config.notesDir, { recursive: true });
    const file = path.join(config.notesDir, `${note.slug}.md`);
    await fs.writeFile(file, noteToMarkdown(note), 'utf8');
    return file;
  } catch (err) {
    logger.error('failed to write note markdown', err, {
      source: 'notes.writeNoteFile',
      slug: note.slug,
    });
    return null;
  }
}

// Remove the note's file when it is deleted from the database, so no dead copy stays on disk.
export async function removeNoteFile(slug) {
  if (!slug) return false;
  try {
    await fs.rm(path.join(config.notesDir, `${slug}.md`), { force: true });
    return true;
  } catch (err) {
    logger.warn('failed to remove note markdown', err, { source: 'notes.removeNoteFile', slug });
    return false;
  }
}

export async function exportAllNotes() {
  const { rows } = await query(
    'SELECT id, title, body, tags, slug, created_at FROM notes ORDER BY id',
  );
  let written = 0;
  for (const row of rows) if (await writeNoteFile(row)) written += 1;
  logger.info('notes exported to markdown', {
    count: rows.length,
    written,
    dir: config.notesDir,
  });
  return { count: rows.length, written };
}
