// اتجاه النص العربي في تليجرام: السطر اللي فيه عربي + اسم إنجليزي أو مسار بيتقلب
// على المستخدم. الحل ثلاث علامات يونيكود: RLM في أول السطر، وعزل LRI…PDI حوالين
// أي مقطع لاتيني عشان ما يقلبش ترتيب العربي حواليه.
const RLM = '\u200F';
const LRI = '\u2066';
const PDI = '\u2069';

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ASCII_RUN = /[\x20-\x7E]+/g;

// بنعزل المقاطع اللاتينية بس، والمسافات على الأطراف تفضل بره العزل
// عشان الكلمات ما تلزقش في بعضها.
function isolateAscii(line) {
  return line.replace(ASCII_RUN, (run) => {
    const lead = run.match(/^\s*/)[0];
    const trail = run.match(/\s*$/)[0];
    const core = run.slice(lead.length, run.length - trail.length);
    if (!/[A-Za-z0-9]/.test(core)) return run;
    return `${lead}${LRI}${core}${PDI}${trail}`;
  });
}

// السطور جوه بلوك كود أو بين `...` بتفضل زي ما هي: أي علامة جواها بتظهر في الكود.
export function formatForRtl(text) {
  const value = String(text ?? '');
  // الرسائل الإنجليزية الخالصة أو اللي مفيهاش عربي مبتتلمسش خالص.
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
      out.push(line); // متظبط قبل كده
      continue;
    }
    const pieces = line.split(/(`[^`]*`)/g);
    const rebuilt = pieces.map((piece, i) => (i % 2 === 1 ? piece : isolateAscii(piece))).join('');
    out.push(`${RLM}${rebuilt}`);
  }
  return out.join('\n');
}
