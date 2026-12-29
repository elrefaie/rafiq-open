// Reading Excel files (xlsx) without any library: an xlsx file is a ZIP holding XML, so it is
// unpacked with our own zip reader and then the cells are read.
import { readZip } from './zip.js';

const MAX_ROWS = 200;
const MAX_COLS = 30;

function unescapeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// Shared cell strings: every <si> holds one or more <t>.
export function parseSharedStrings(xml) {
  const out = [];
  for (const si of String(xml || '').match(/<si[\s\S]*?<\/si>/g) || []) {
    const texts = [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1]));
    out.push(texts.join(''));
  }
  return out;
}

function columnIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/gi, '').toUpperCase();
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

// One sheet: every row becomes an array of values, and empty cells keep their place.
export function parseSheet(xml, shared = [], { maxRows = MAX_ROWS, maxCols = MAX_COLS } = {}) {
  const rows = [];
  for (const rowXml of String(xml || '').match(/<row[\s\S]*?<\/row>/g) || []) {
    if (rows.length >= maxRows) break;
    const row = [];
    for (const cell of rowXml.match(/<c[\s\S]*?(?:\/>|<\/c>)/g) || []) {
      const ref = /r="([A-Z]+\d+)"/i.exec(cell)?.[1];
      const type = /t="([^"]+)"/.exec(cell)?.[1] || '';
      let value = '';
      if (type === 's') {
        const index = Number(/<v>([\s\S]*?)<\/v>/.exec(cell)?.[1]);
        value = Number.isFinite(index) ? shared[index] || '' : '';
      } else if (type === 'inlineStr') {
        value = [...cell.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');
      } else {
        value = unescapeXml(/<v>([\s\S]*?)<\/v>/.exec(cell)?.[1] || '');
      }
      const col = ref ? columnIndex(ref) : row.length;
      if (col >= maxCols) continue;
      row[col] = value;
    }
    rows.push(row.map((v) => (v === undefined ? '' : v)));
  }
  return rows;
}

export function readXlsx(buffer) {
  const archive = readZip(buffer);
  const byName = new Map(archive.files.map((file) => [file.name, file.text]));
  const shared = parseSharedStrings(byName.get('xl/sharedStrings.xml') || '');
  const sheetNames = [...byName.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort();
  if (!sheetNames.length) throw new Error('The file is not a readable Excel sheet.');
  const sheets = sheetNames.map((name) => ({
    name,
    rows: parseSheet(byName.get(name), shared),
  }));
  return { sheets, truncated: archive.files.length >= 40 };
}

// The shape the model reads: one row per line, values separated by |.
export function sheetsToText(workbook, fileName = '') {
  const lines = [`Sheet contents "${fileName}":`];
  for (const sheet of workbook.sheets) {
    lines.push('', `# ${sheet.name} (${sheet.rows.length} rows)`);
    for (const row of sheet.rows) {
      const cells = row.map((cell) => String(cell).replace(/\|/g, '/')).join(' | ');
      if (cells.trim()) lines.push(cells);
    }
  }
  return lines.join('\n');
}
