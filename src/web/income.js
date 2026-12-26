// صفحة «منافذ الدخل»: كل منفذ دخل لصاحب الحساب، فرصته، وحالته.
// الأرقام مقصودة إنها فاضية — مفيش دخل متأكد لسه، ومفيش أرقام مخترعة.
import { escapeHtml } from './pages.js';
import { page } from './app.js';

const STREAMS = [
  {
    key: 'zatca',
    ar: {
      name: 'ZATCA — ربط الفاتورة الإلكترونية',
      line: 'منتج APEX بيوصّل أنظمة الشركات بفاتورة هيئة الزكاة السعودية. الفرصة: إلزامي لمعظم الشركات المسجلة في القيمة المضافة من فبراير ٢٠٢٧، ومعظم الأنظمة القديمة محتاجة حد يوصّلها.',
      status: 'قيد البناء',
    },
    en: {
      name: 'ZATCA — e-invoicing connector',
      line: 'An APEX product that connects company systems to Saudi ZATCA Fatoora. Most VAT-registered firms must comply from Feb 2027, and legacy systems need someone to wire them up.',
      status: 'In progress',
    },
  },
  {
    key: 'apex',
    ar: {
      name: 'فريلانس Oracle APEX',
      line: 'تطوير تطبيقات APEX للشركات. الفرصة: طلب مستمر في مصر والخليج، وشركات كتير عندها أنظمة قديمة محتاجة واجهات وتقارير جديدة.',
      status: 'بيدوّر على شغل',
    },
    en: {
      name: 'Oracle APEX freelance',
      line: 'Building APEX applications for companies. Steady demand in Egypt and the Gulf, with plenty of legacy systems needing new screens and reports.',
      status: 'Looking',
    },
  },
  {
    key: 'jasper',
    ar: {
      name: 'تقارير JasperReports',
      line: 'تطوير تقارير JasperReports للشركات اللي شغالة على أنظمة Oracle و APEX و EBS. الفرصة: كل شركة على Oracle محتاجة تقارير مخصصة بشكل مستمر، والطلب موجود في مصر والخليج.',
      status: 'فكرة جديدة',
    },
    en: {
      name: 'JasperReports development',
      line: 'Building JasperReports for companies running Oracle, APEX and EBS. Every Oracle shop needs custom reports on an ongoing basis, in Egypt and the Gulf.',
      status: 'New idea',
    },
  },
  {
    key: 'ai-data',
    ar: {
      name: 'داتا الذكاء الاصطناعي',
      line: 'شغل تدريب وتقييم موديلات على منصات زي Outlier. الفرصة: شغل عن بُعد بالساعة ومش محتاج عميل.',
      status: 'حساب جاهز',
    },
    en: {
      name: 'AI training data',
      line: 'Training and evaluating models on platforms like Outlier. Remote hourly work with no client needed.',
      status: 'Account ready',
    },
  },
  {
    key: 'youtube',
    ar: {
      name: 'قناة يوتيوب',
      line: 'قناة أغاني على يوتيوب. الفرصة: دخل إعلانات تراكمي، بس بياخد وقت لحد ما القناة تكبر.',
      status: 'لسه ما بدأتش',
    },
    en: {
      name: 'YouTube channel',
      line: 'A songs channel. Ad revenue compounds, but it takes time before the channel carries itself.',
      status: 'Not started',
    },
  },
];

const L = {
  ar: {
    title: 'منافذ الدخل',
    intro: 'المنافذ اللي بتفكر فيها أو شغال عليها، والفرصة في كل واحد، وحالته.',
    income: 'الدخل',
    unknown: '— (تقديري)',
    status: 'الحالة',
    note: 'الأرقام فاضية عن قصد: مفيش رقم دخل متأكد لسه، وأي رقم تقديري هيتعلّم إنه تقديري.',
  },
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
  const code = lang === 'en' ? 'en' : 'ar';
  const s = L[code];

  const cards = STREAMS.map((stream) => {
    const row = stream[code];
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

// آخر تحديث: 26 ديسمبر 2026 — تصحيح سطر عربي مختلط في وصف JasperReports.
