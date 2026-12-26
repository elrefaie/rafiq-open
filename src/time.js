// أدوات الوقت: كل الحسابات بتتعمل على توقيت مصر (أو TZ) مش على توقيت السيرفر.
import { config } from './config.js';

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

export function normalizeDigits(input) {
  return String(input ?? '').replace(/[٠-٩]/g, (d) => AR_DIGITS[d]);
}

export function partsInTz(date, tz = config.timezone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) if (p.type !== 'literal') parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function tzOffsetMs(date, tz) {
  const p = partsInTz(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - date.getTime();
}

// يحوّل وقت ساعة الحيط في توقيت معيّن إلى Date حقيقي (UTC).
export function zonedToUtc({ year, month, day, hour = 0, minute = 0 }, tz = config.timezone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = tzOffsetMs(new Date(guess), tz);
  let ts = guess - offset;
  offset = tzOffsetMs(new Date(ts), tz);
  return new Date(guess - offset);
}

const pad = (n) => String(n).padStart(2, '0');

export function formatLocal(date, tz = config.timezone) {
  const p = partsInTz(date, tz);
  return `${p.day}/${p.month}/${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

export function formatLocalFull(date, tz = config.timezone) {
  const weekday = new Intl.DateTimeFormat('ar-EG', { timeZone: tz, weekday: 'long' }).format(date);
  return `${weekday} ${formatLocal(date, tz)}`;
}

// مدة الاجتماع بالدقايق والثواني: 119 ثانية كانت بتتعرض «1 د» والتقريب
// لتحت بيخلي الاجتماع دقيقتين يبان دقيقة.
export function mmss(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function dayKey(date, tz = config.timezone) {
  const p = partsInTz(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

// حدود "النهاردة" بتوقيت المستخدم، كـ Date (UTC) عشان نستعلم بيها من الداتابيز.
export function todayRange(now = new Date(), tz = config.timezone) {
  const p = partsInTz(now, tz);
  const start = zonedToUtc({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0 }, tz);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

const MERIDIEM = [
  [/^(?:ص|صباح|صباحا|صباحاً|الصبح|الفجر|am|a\.m\.?)$/, 'am'],
  [/^(?:م|مساء|مساءً|مساءا|بالليل|بعد\s*الضهر|بعد\s*الظهر|العصر|pm|p\.m\.?)$/, 'pm'],
];

function meridiemOf(word) {
  const w = String(word || '').replace(/[.،]/g, '').trim();
  for (const [re, value] of MERIDIEM) if (re.test(w)) return value;
  return null;
}

const UNIT_MINUTES = [
  [/^(?:دقيق|دقيقه|دقيقة|دقايق|دقائق|min|mins|minute|minutes|m)$/, 1],
  [/^(?:ساع|ساعه|ساعة|ساعات|hour|hours|hr|hrs|h)$/, 60],
  [/^(?:يوم|أيام|ايام|day|days)$/, 1440],
];

/**
 * يحوّل صيغة وقت طبيعية (عربي أو إنجليزي) أو ISO إلى Date.
 * بيرجع { ok: true, due } أو { ok: false, error }.
 */
export function parseWhen(input, { now = new Date(), tz = config.timezone } = {}) {
  if (input === undefined || input === null || String(input).trim() === '') {
    return { ok: false, error: 'مفيش وقت محدد.' };
  }
  const raw = normalizeDigits(String(input)).trim();
  const s = raw.toLowerCase().replace(/\s+/g, ' ');

  // 1) ISO فيه توقيت صريح
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(:\d{2})?(z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const due = new Date(s);
    if (!Number.isNaN(due.getTime())) return { ok: true, due };
  }

  // 2) ISO محلي (تاريخ ووقت من غير توقيت، أو تاريخ بس)
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?$/);
  if (iso) {
    const due = zonedToUtc(
      {
        year: Number(iso[1]),
        month: Number(iso[2]),
        day: Number(iso[3]),
        hour: iso[4] ? Number(iso[4]) : 9,
        minute: iso[5] ? Number(iso[5]) : 0,
      },
      tz,
    );
    return { ok: true, due };
  }

  let baseDay = null; // 'today' | 'tomorrow' | 'after_tomorrow'
  let offsetMinutes = null;

  // 3) بعد X دقيقة/ساعة/يوم  +  نص ساعة / ساعة ونص / ساعتين
  const rel = s.match(/(?:بعد|في خلال|خلال|in)\s*(\d+(?:\.\d+)?)?\s*([\p{L}]+)/u);
  if (/نص\s*ساع/.test(s) && !/ساع/.test(s.replace(/نص\s*ساع\S*/, ''))) offsetMinutes = 30;
  if (/ربع\s*ساع/.test(s)) offsetMinutes = 15;
  if (/ساع(?:ة|ه)?\s*ونص/.test(s)) offsetMinutes = 90;
  if (/(?:^|\s)ساعتين(?:\s|$)/.test(s)) offsetMinutes = 120;
  if (/(?:^|\s)دقيقتين(?:\s|$)/.test(s)) offsetMinutes = 2;
  if (/(?:^|\s)يومين(?:\s|$)/.test(s)) offsetMinutes = 2880;
  if (rel) {
    const amount = rel[1] === undefined ? 1 : Number(rel[1]);
    const unitWord = rel[2].replace(/[^\p{L}]/gu, '');
    const unit = UNIT_MINUTES.find(([re]) => re.test(unitWord));
    if (unit && Number.isFinite(amount)) offsetMinutes = amount * unit[1];
  }
  if (offsetMinutes !== null) {
    return { ok: true, due: new Date(now.getTime() + offsetMinutes * 60_000) };
  }

  // 4) يوم الأسبوع النسبي
  if (/بعد\s*بكرة|بعد\s*غد|after tomorrow/.test(s)) baseDay = 'after_tomorrow';
  else if (/بكرة|بكره|غدا|غداً|غدًا|غد|tomorrow/.test(s)) baseDay = 'tomorrow';
  else if (/النهاردة|النهارده|اليوم|today|دلوقتي|now/.test(s)) baseDay = 'today';

  // 5) ساعة محددة
  const clock = s.match(/(\d{1,2})(?::(\d{1,2}))?\s*(ص|صباحاً|صباحا|الصبح|الفجر|م|مساءً|مساء|بالليل|بعد الضهر|بعد الظهر|العصر|am|pm|a\.m\.?|p\.m\.?)?/);
  let hour = null;
  let minute = 0;
  let meridiem = null;
  if (clock) {
    hour = Number(clock[1]);
    minute = clock[2] ? Number(clock[2]) : 0;
    meridiem = meridiemOf(clock[3]);
    if (/^\s*(?:الساعة|الساعه)\s*\d/.test(s) === false && !clock[2] && !meridiem) {
      // رقم لوحده من غير سياق وقت: مش هنعتبره وقت
      hour = null;
    }
  }
  if (/الساعة|الساعه/.test(s) && hour === null) {
    const alt = s.match(/(?:الساعة|الساعه)\s*(\d{1,2})(?::(\d{1,2}))?\s*(ص|صباحاً|صباحا|الصبح|الفجر|م|مساءً|مساء|بالليل|بعد الضهر|بعد الظهر|العصر|am|pm)?/);
    if (alt) {
      hour = Number(alt[1]);
      minute = alt[2] ? Number(alt[2]) : 0;
      meridiem = meridiemOf(alt[3]);
    }
  }

  if (hour === null && baseDay === null) return { ok: false, error: 'مفيش وقت واضح في الكلام.' };
  if (hour !== null && (hour > 23 || minute > 59)) return { ok: false, error: 'الوقت غير صحيح.' };

  const p = partsInTz(now, tz);
  const dayShift = baseDay === 'tomorrow' ? 1 : baseDay === 'after_tomorrow' ? 2 : 0;
  const base = new Date(zonedToUtc({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0 }, tz).getTime() + dayShift * 86_400_000);
  const bp = partsInTz(base, tz);

  if (hour === null) {
    // "بكرة" من غير ساعة → 9 الصبح
    return { ok: true, due: zonedToUtc({ year: bp.year, month: bp.month, day: bp.day, hour: 9, minute: 0 }, tz) };
  }

  let resolvedHour = hour;
  if (meridiem === 'pm' && resolvedHour < 12) resolvedHour += 12;
  if (meridiem === 'am' && resolvedHour === 12) resolvedHour = 0;

  const at = (h) => zonedToUtc({ year: bp.year, month: bp.month, day: bp.day, hour: h, minute }, tz);
  const nextDay = (h) => new Date(at(h).getTime() + 86_400_000);

  // من غير (ص/م) ورقم من 1 لـ 12: أقرب وقت جاي هو المقصود.
  if (!meridiem && resolvedHour >= 1 && resolvedHour <= 12) {
    const candidates = [at(resolvedHour), at(resolvedHour + 12), nextDay(resolvedHour), nextDay(resolvedHour + 12)]
      .filter((d) => d.getTime() > now.getTime())
      .sort((a, b) => a - b);
    return { ok: true, due: candidates[0] };
  }

  const due = at(resolvedHour);
  if (due.getTime() <= now.getTime()) {
    if (baseDay === 'today') {
      return { ok: false, error: `الوقت ${pad(resolvedHour)}:${pad(minute)} عدّى النهاردة.` };
    }
    return { ok: true, due: nextDay(resolvedHour) };
  }
  return { ok: true, due };
}

