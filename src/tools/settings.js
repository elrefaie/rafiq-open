// أداة التفضيلات: اللغة والثيم بيتغيروا من الشات وبيتحفظوا على حساب المستخدم،
// فالصفحة بتفتح بنفس الإعداد على أي جهاز.
import { setPreferences } from '../users.js';

export async function settingsTool(args = {}, user = {}) {
  const rawLang = String(args.lang || '').toLowerCase();
  const rawTheme = String(args.theme || '').toLowerCase();
  const lang = ['ar', 'عربي', 'arabic', 'العربية'].includes(rawLang) ? 'ar'
    : ['en', 'english', 'انجليزي', 'إنجليزي'].includes(rawLang) ? 'en'
      : null;
  const theme = ['dark', 'ليلي', 'night'].includes(rawTheme) ? 'dark'
    : ['light', 'نهاري', 'day'].includes(rawTheme) ? 'light'
      : null;

  if (!lang && !theme) {
    return { ok: false, error: 'قول عايز تغيّر إيه: اللغة (عربي/إنجليزي) ولا الثيم (نهاري/ليلي).' };
  }
  const saved = await setPreferences(user.id, { lang, theme });
  if (!saved) return { ok: false, error: 'مش قادر أحفظ التفضيل.' };
  const parts = [];
  if (lang) parts.push(lang === 'ar' ? 'اللغة عربي' : 'اللغة إنجليزي');
  if (theme) parts.push(theme === 'dark' ? 'الثيم ليلي' : 'الثيم نهاري');
  return {
    ok: true,
    lang: saved.lang,
    theme: saved.theme,
    text: `تمام، ${parts.join(' و')}. هتلاقي ده متطبق على الموقع في المرة الجاية اللي تفتحه.`,
  };
}
