// Text direction in Telegram: a line mixing a right-to-left script with an English name or a path
// comes out reversed for the reader. The fix is three Unicode marks: RLM at the start of the line,
// and LRI...PDI isolation around any Latin run so it does not flip the order around it.
const RLM = '\u200F';
const LRI = '\u2066';
const PDI = '\u2069';

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ASCII_RUN = /[\x20-\x7E]+/g;

// Only the Latin runs are isolated, and the spaces at the edges stay outside the isolation
// so words do not run into each other.
function isolateAscii(line) {
  return line.replace(ASCII_RUN, (run) => {
    const lead = run.match(/^\s*/)[0];
    const trail = run.match(/\s*$/)[0];
    const core = run.slice(lead.length, run.length - trail.length);
    if (!/[A-Za-z0-9]/.test(core)) return run;
    return `${lead}${LRI}${core}${PDI}${trail}`;
  });
}

// Lines inside a code block or between backticks stay as they are: any mark inside would show up in the code.
export function formatForRtl(text) {
  const value = String(text ?? '');
  // Plain English messages, or any message with no right-to-left script, are left untouched.
  if (!value || !ARABIC.test(value)) return value;

  const out = [];
  let inFence = false;
  for (const line of value.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence || !line.trim() || /^https?:\/\/\S+$/i.test(line.trim())) {
      out.push(line);
      continue;
    }
    if (line.startsWith(RLM)) {
      out.push(line); // already handled
      continue;
    }
    const pieces = line.split(/(`[^`]*`)/g);
    const rebuilt = pieces.map((piece, i) => (i % 2 === 1 ? piece : isolateAscii(piece))).join('');
    out.push(`${RLM}${rebuilt}`);
  }
  return out.join('\n');
}
