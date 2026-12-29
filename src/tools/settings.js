// The preferences tool: language and theme are changed from the chat and saved on the user's
// account, so the page opens with the same setting on any device.
import { setPreferences } from '../users.js';

export async function settingsTool(args = {}, user = {}) {
  const rawLang = String(args.lang || '').toLowerCase();
  const rawTheme = String(args.theme || '').toLowerCase();
  const lang = ['ar', 'arabic'].includes(rawLang) ? 'ar'
    : ['en', 'english'].includes(rawLang) ? 'en'
      : null;
  const theme = ['dark', 'night'].includes(rawTheme) ? 'dark'
    : ['light', 'day'].includes(rawTheme) ? 'light'
      : null;

  if (!lang && !theme) {
    return { ok: false, error: 'Say what to change: the language (ar/en) or the theme (light/dark).' };
  }
  const saved = await setPreferences(user.id, { lang, theme });
  if (!saved) return { ok: false, error: 'Could not save the preference.' };
  const parts = [];
  if (lang) parts.push(lang === 'ar' ? 'language Arabic' : 'language English');
  if (theme) parts.push(theme === 'dark' ? 'theme dark' : 'theme light');
  return {
    ok: true,
    lang: saved.lang,
    theme: saved.theme,
    text: `Done, ${parts.join(' and ')}. It will apply on the site the next time you open it.`,
  };
}
