// صفحات الويب: هيكل واحد لكل الشاشات (شريط علوي + محتوى + تذييل)، والنصوص
// كلها من قاموس الترجمة (عربي/إنجليزي) — مفيش نص ثابت في الكود. ردود المساعد
// في المحادثة تفضل زي ما هي لأنها كلام رفيق نفسه. كل نص من الداتابيز بيتعمله escape.
import { config } from '../config.js';
import { dirFor, normalizeLang, t } from './i18n.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// أيقونات الشريط السفلي: مسارات بسيطة بخط واحد، بترث لون العنصر (currentColor).
const ICONS = {
  '/web': '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  '/web/chat': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  '/web/notes': '<path d="M2 6h4M2 10h4M2 14h4M2 18h4"/><path d="M4 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M16 2v20"/>',
  '/web/reminders': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  '/web/expenses': '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  '/web/status': '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  '/web/meetings': '<path d="M8 2v4M16 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/>',
  '/web/monjaz': '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  '/web/board': '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  '/web/automations': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  '/web/income': '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M14.5 9.8c-.6-.5-1.5-.8-2.5-.8-1.4 0-2.5.7-2.5 1.8 0 2.6 5 1.4 5 3.8 0 1.1-1.1 1.8-2.5 1.8-1 0-1.9-.3-2.5-.8"/>',
  '/web/admin': '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};

export function navItems(lang) {
  return [
    ['/web', t(lang, 'nav_home')],
    ['/web/chat', t(lang, 'nav_chat')],
    ['/web/notes', t(lang, 'nav_notes')],
    ['/web/reminders', t(lang, 'nav_reminders')],
    ['/web/expenses', t(lang, 'nav_expenses')],
    ['/web/status', t(lang, 'nav_status')],
    ['/web/meetings', lang === 'en' ? 'Meetings' : 'الاجتماعات'],
    ['/web/monjaz', lang === 'en' ? 'Monjaz' : 'منجز'],
    ['/web/board', lang === 'en' ? 'Where things stand' : 'كل حاجة وصلت لفين'],
  ];
}

function navLink(href, label, active) {
  const current = href === active ? ' aria-current="page"' : '';
  const icon = ICONS[href]
    ? `<span class="ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[href]}</svg></span>`
    : '';
  return `<a href="${href}"${current}>${icon}<span class="lbl">${escapeHtml(label)}</span></a>`;
}

export function navHtml(user, active = '', lang = 'ar') {
  const items = navItems(lang).map(([href, label]) => navLink(href, label, active));
  items.push(navLink('/web/automations', lang === 'en' ? 'Automations' : 'الأوتوميشن', active)); if (user?.role === 'owner') items.push(navLink('/web/admin', t(lang, 'nav_admin'), active));
  items.push(`<form method="post" action="/logout"><button class="ghost small" type="submit">${escapeHtml(t(lang, 'logout'))}</button></form>`);
  const menuLabel = escapeHtml(t(lang, 'nav_menu')); return `<input type="checkbox" id="navtoggle" class="navtoggle" hidden><label class="navbtn" for="navtoggle" aria-label="${menuLabel}" title="${menuLabel}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg></label><label class="scrim" for="navtoggle" aria-hidden="true"></label><nav class="drawer" aria-label="${menuLabel}"><div class="drawer-title">${menuLabel}</div>${drawerGroups(user, active, lang)}${items.slice(-1).join('')}</nav>`;
}

// زراير التفضيل: الوضع (فاتح/غامق) واللغة. لينكات عادية، والاختيار بيتحفظ في كوكي.
// أيقونة الوضع بتوضح الوضع الحالي: شمس للفاتح وقمر للغامق، وثابتة الاتجاه في العربي.
const SUN_ICON = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';
const MOON_ICON = '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';

export function prefsHtml(theme, lang, back = '') {
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const themeLabel = t(lang, theme === 'dark' ? 'theme_to_light' : 'theme_to_dark');
  const nextLang = normalizeLang(lang) === 'en' ? 'ar' : 'en';
  const langLabel = t(lang, nextLang === 'en' ? 'lang_to_en' : 'lang_to_ar');
  // الأيقونة بتوضح الوضع الحالي: شمس في الفاتح وقمر في الغامق.
  const icon = theme === 'dark' ? MOON_ICON : SUN_ICON;
  const code = normalizeLang(lang);
  // بنرجّعه لنفس الصفحة اللي هو واقف فيها بعد تغيير اللغة أو الوضع، مش للرئيسية.
  const backParam = back ? `&back=${encodeURIComponent(back)}` : '';
  return `<div class="prefs" dir="ltr">
      <a class="pref-toggle pref-lang" href="/pref?lang=${nextLang}${backParam}" title="${escapeHtml(langLabel)}" aria-label="${escapeHtml(langLabel)}"><span class="${code === 'en' ? 'on' : ''}" aria-hidden="true">EN</span><span class="sep" aria-hidden="true">/</span><span class="${code === 'ar' ? 'on' : ''}" aria-hidden="true">AR</span></a>
      <a class="pref-toggle" href="/pref?theme=${nextTheme}${backParam}" title="${escapeHtml(themeLabel)}" aria-label="${escapeHtml(themeLabel)}"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${icon}</svg></a>
    </div>`;
}

export function layout({ title, body, user = null, active = '', path = '', auth = false, theme = 'light', lang = 'ar', header = null }) {
  const code = normalizeLang(lang);
  const brand = t(code, 'brand');
  const topbar = header || (auth
    ? `<header class="topbar auth-bar"><a class="brand" href="/login"><img src="/static/mark.png" alt="" width="26" height="26">${escapeHtml(brand)}</a>${prefsHtml(theme, code, path || '/login')}</header>`
    : `<header class="topbar">
         <a class="brand" href="/web"><img src="/static/mark.png" alt="" width="28" height="28">${escapeHtml(brand)}</a>
         ${navHtml(user, active, code)}
         ${prefsHtml(theme, code, path || active || '/web')}
       </header>`);
  return `<!doctype html>
<html lang="${code}" dir="${dirFor(code)}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0E7C66">
<title>${escapeHtml(title)} · ${escapeHtml(brand)}</title>
<meta name="description" content="${escapeHtml(t(code, 'tagline'))}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(title)} · ${escapeHtml(brand)}">
<meta property="og:description" content="${escapeHtml(t(code, 'tagline'))}">
<meta property="og:image" content="${escapeHtml(config.publicUrl || '')}/static/og.png">
<meta property="og:locale" content="${code === 'ar' ? 'ar_EG' : 'en_US'}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escapeHtml(config.publicUrl || '')}/static/og.png">
<link rel="icon" href="/static/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/static/favicon-48.png" sizes="48x48" type="image/png">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700&family=Cairo:wght@600;700;800&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="/static/rafiq.css">
</head>
<body>
<div class="shell">
${topbar}
<main class="container" id="main">
${body}
</main>
<footer class="foot">${escapeHtml(t(code, 'footer'))}</footer>
</div>
</body>
</html>`;
}

export function loginPage({ error = '', hasPassword = true, google = false, theme = 'light', lang = 'ar' } = {}) {
  const code = normalizeLang(lang);
  const form = hasPassword
    ? `<form method="post" action="/login" novalidate>
         ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
         <div>
           <label for="username">${escapeHtml(t(code, 'username_label'))}</label>
           <input id="username" name="username" autocomplete="username" inputmode="text" required
                  placeholder="${escapeHtml(t(code, 'username_placeholder'))}">
         </div>
         <div>
           <label for="password">${escapeHtml(t(code, 'password_label'))}</label>
           <input id="password" name="password" type="password" autocomplete="current-password" required>
         </div>
         <button type="submit">${escapeHtml(t(code, 'login_submit'))}</button>
       </form>
       ${google ? `<p class="note"><a href="/auth/google">${escapeHtml(t(code, 'login_google'))}</a></p>` : ''}
       <p class="note">${escapeHtml(t(code, 'login_help'))}</p>`
    : `<div class="alert">${escapeHtml(t(code, 'no_password_title'))}</div>
       <p class="note">${escapeHtml(t(code, 'no_password_help'))}</p>`;

  const body = `<section class="card auth">
      <div class="logo-lockup">
        <img class="mark" src="/static/mark.png" alt="" width="64" height="64">
        <img class="wordmark light-only" src="/static/wordmark-light.svg" alt="${escapeHtml(t(code, 'brand'))}">
        <img class="wordmark dark-only" src="/static/wordmark-dark.svg" alt="${escapeHtml(t(code, 'brand'))}">
      </div>
      <h1>${escapeHtml(t(code, 'login_title'))}</h1>
      ${form}
    </section>`;
  return layout({ title: t(code, 'login_title'), body, auth: true, theme, lang: code });
}

export function setupPage({ token, error = '', theme = 'light', lang = 'ar' } = {}) {
  const code = normalizeLang(lang);
  const body = `<section class="card auth">
      <div class="logo-lockup"><img class="mark" src="/static/mark.png" alt="" width="64" height="64"></div>
      <h1>${escapeHtml(t(code, 'setup_title'))}</h1>
      ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/setup">
        <input type="hidden" name="token" value="${escapeHtml(token)}">
        <div>
          <label for="password">${escapeHtml(t(code, 'setup_password'))}</label>
          <input id="password" name="password" type="password" autocomplete="new-password" required minlength="8">
        </div>
        <div>
          <label for="confirm">${escapeHtml(t(code, 'setup_confirm'))}</label>
          <input id="confirm" name="confirm" type="password" autocomplete="new-password" required minlength="8">
        </div>
        <button type="submit">${escapeHtml(t(code, 'setup_submit'))}</button>
      </form>
      <p class="note">${escapeHtml(t(code, 'setup_note'))}</p>
    </section>`;
  return layout({ title: t(code, 'setup_title'), body, auth: true, theme, lang: code });
}

// صفحة التسجيل العام /join: الفورم بيسأل اسم ويوزر وباسورد، وفيه حقل مخفي
// (trap) للبوتات وحقل وقت عشان نرفض أي إرسال أسرع من ثانية.
export function joinPage({ error = '', values = {}, started = 0, theme = 'light', lang = 'ar' } = {}) {
  const code = normalizeLang(lang);
  const body = `<section class="card auth">
      <div class="logo-lockup"><img class="mark" src="/static/mark.png" alt="" width="64" height="64"></div>
      <h1>${escapeHtml(t(code, 'join_title'))}</h1>
      <p class="note">${escapeHtml(t(code, 'join_intro'))}</p>
      ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/join">
        <input type="hidden" name="started" value="${escapeHtml(started)}">
        <div class="trap" aria-hidden="true">
          <label for="website">Website</label>
          <input id="website" name="website" tabindex="-1" autocomplete="off">
        </div>
        <div>
          <label for="name">${escapeHtml(t(code, 'join_name'))}</label>
          <input id="name" name="name" autocomplete="name" required maxlength="60"
                 value="${escapeHtml(values.name || '')}">
        </div>
        <div>
          <label for="username">${escapeHtml(t(code, 'join_username'))}</label>
          <input id="username" name="username" autocomplete="username" required maxlength="20"
                 value="${escapeHtml(values.username || '')}">
        </div>
        <div>
          <label for="password">${escapeHtml(t(code, 'join_password'))}</label>
          <input id="password" name="password" type="password" autocomplete="new-password" required minlength="10">
        </div>
        <div>
          <label for="confirm">${escapeHtml(t(code, 'join_confirm'))}</label>
          <input id="confirm" name="confirm" type="password" autocomplete="new-password" required minlength="10">
        </div>
        <button type="submit">${escapeHtml(t(code, 'join_submit'))}</button>
      </form>
      <p class="note">${escapeHtml(t(code, 'join_note'))}</p>
      <p class="note"><a href="/login">${escapeHtml(t(code, 'join_have_account'))}</a></p>
    </section>`;
  return layout({ title: t(code, 'join_title'), body, auth: true, theme, lang: code });
}

export function joinDonePage({ theme = 'light', lang = 'ar' } = {}) {
  const code = normalizeLang(lang);
  const body = `<section class="card auth">
      <div class="logo-lockup"><img class="mark" src="/static/mark.png" alt="" width="64" height="64"></div>
      <h1>${escapeHtml(t(code, 'join_done_title'))}</h1>
      <p class="note">${escapeHtml(t(code, 'join_done_body'))}</p>
      <p class="note"><a href="/login">${escapeHtml(t(code, 'join_have_account'))}</a></p>
    </section>`;
  return layout({ title: t(code, 'join_done_title'), body, auth: true, theme, lang: code });
}

// مجموعات المنيو الجانبية: كل مجموعة عنوان صغير وعناصرها بأيقونات.
function drawerGroups(user, active, lang) {
    const en = normalizeLang(lang) === 'en';
    const groups = [
      { title: en ? 'Talk' : 'المحادثة', items: [['/web', t(lang, 'nav_home')], ['/web/chat', t(lang, 'nav_chat')]] },
      { title: en ? 'Your day' : 'يومك', items: [['/web/monjaz', en ? 'Monjaz' : 'منجز'], ['/web/board', en ? 'Where things stand' : 'كل حاجة وصلت لفين'], ['/web/notes', t(lang, 'nav_notes')], ['/web/reminders', t(lang, 'nav_reminders')], ['/web/expenses', t(lang, 'nav_expenses')], ['/web/income', en ? 'Income streams' : 'منافذ الدخل'], ['/web/meetings', en ? 'Meetings' : 'الاجتماعات']] },
      { title: en ? 'Rafiq' : 'رفيق', items: [['/web/status', t(lang, 'nav_status')], ['/web/automations', en ? 'Automations' : 'الأوتوميشن']] },
        ];
    if (user && user.role === 'owner') groups.push({ title: en ? 'Manage' : 'الإدارة', items: [['/web/admin', t(lang, 'nav_admin')]] });
    return groups.map((g) => `<div class="drawer-group"><p class="drawer-group-title">${escapeHtml(g.title)}</p>${g.items.map(([href, label]) => navLink(href, label, active)).join('')}</div>`).join('');
}

