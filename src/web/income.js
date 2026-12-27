// Income streams page: every income stream for the account owner, the opportunity in it,
// and where it stands. The numbers are blank on purpose: nothing is confirmed and none are invented.
import { escapeHtml } from './pages.js';
import { page } from './app.js';

const STREAMS = [
  {
    key: 'zatca',
    en: {
      name: 'ZATCA — e-invoicing connector',
      line: 'An APEX product that connects company systems to Saudi ZATCA Fatoora. Most VAT-registered firms must comply from Feb 2027, and legacy systems need someone to wire them up.',
      status: 'In progress',
    },
  },
  {
    key: 'apex',
    en: {
      name: 'Oracle APEX freelance',
      line: 'Building APEX applications for companies. Steady demand in Egypt and the Gulf, with plenty of legacy systems needing new screens and reports.',
      status: 'Looking',
    },
  },
  {
    key: 'jasper',
    en: {
      name: 'JasperReports development',
      line: 'Building JasperReports for companies running Oracle, APEX and EBS. Every Oracle shop needs custom reports on an ongoing basis, in Egypt and the Gulf.',
      status: 'New idea',
    },
  },
  {
    key: 'ai-data',
    en: {
      name: 'AI training data',
      line: 'Training and evaluating models on platforms like Outlier. Remote hourly work with no client needed.',
      status: 'Account ready',
    },
  },
  {
    key: 'youtube',
    en: {
      name: 'YouTube channel',
      line: 'A songs channel. Ad revenue compounds, but it takes time before the channel carries itself.',
      status: 'Not started',
    },
  },
];

const L = {
  en: {
    title: 'Income streams',
    intro: 'The streams you are working on or thinking about, the opportunity in each, and where it stands.',
    income: 'Income',
    unknown: '— (estimate)',
    status: 'Status',
    note: 'Numbers are left blank on purpose: nothing is confirmed yet, and any estimate is labelled as one.',
  },
};

export function incomePage({ user, lang = 'ar', theme = 'light' }) {
  const code = 'en';
  const s = L.en;

  const cards = STREAMS.map((stream) => {
    const row = stream.en;
    return `<article class="in-card">
      <header><h2>${escapeHtml(row.name)}</h2><span class="in-badge">${escapeHtml(row.status)}</span></header>
      <p>${escapeHtml(row.line)}</p>
      <p class="note">${escapeHtml(s.income)}: ${escapeHtml(s.unknown)}</p>
    </article>`;
  }).join('');

  const body = `
  <style>
    .in-wrap { display: flex; flex-direction: column; gap: 16px; }
    .in-card { border: 1px solid var(--border, #DDE3EA); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
    .in-card header { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .in-card h2 { margin: 0; font-size: 17px; }
    .in-card p { margin: 0; line-height: 1.7; }
    .in-badge { font-size: 12px; padding: 3px 9px; border-radius: 999px; background: color-mix(in srgb, var(--chat-send, #008069) 14%, transparent); color: var(--chat-send, #008069); white-space: nowrap; }
  </style>
  <div class="in-wrap">
    <h1>${escapeHtml(s.title)}</h1>
    <p class="note">${escapeHtml(s.intro)}</p>
    ${cards}
    <p class="note">${escapeHtml(s.note)}</p>
  </div>`;

  return page({ title: s.title, user, body, active: '/web/income', theme, lang: code });
}

// Last updated: 26 December 2026 - fixed a mixed-direction line in the JasperReports entry.