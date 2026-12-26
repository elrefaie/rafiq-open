// قراءة أي لينك: r.jina.ai بيحوّل الصفحة لنص عادي، مجاني ومن غير مفتاح.
// الصفحات اللي بتحتاج تسجيل دخول أو JavaScript تقيل بترجع نص فاضي أو شبه فاضي،
// فبنقول للمستخدم الحقيقة بدل ما نألّف له ملخص.
import { config } from '../config.js';

const MAX_CHARS = 6000;

export function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const WALL_HINTS =
  /(sign in to continue|please sign in|log in to continue|enable javascript|checking your browser|captcha|تسجيل الدخول للمتابعة|فعّل الجافاسكريبت)/i;

export async function readLink(rawUrl) {
  const url = normalizeUrl(rawUrl);
  if (!url) return { ok: false, error: 'اللينك مش واضح. ابعتلي رابط كامل.' };

  const res = await fetch(`${config.links.readerBase}/${url}`, {
    headers: {
      // r.jina.ai بيرجّع نص عادي لما نطلب text/plain
      accept: 'text/plain',
      'user-agent': 'RafiqBot/1.0 (+https://example.com)',
    },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    // الطلب اتعمل فعلًا: لازم الرد يوضح كود الحالة وإن ده مش معناه إن العنوان
    // مش متاح، عشان الموديل مايقولش «مش قادر أوصل» على حاجة جربها.
    return {
      ok: false,
      attempted: true,
      via: 'reader',
      status: res.status,
      error: `الطلب اتعمل فعلًا ورجع بكود ${res.status}. ده معناه إن الصفحة محمية أو مش موجودة، مش إن العنوان مش متاح.`,
    };
  }

  const text = (await res.text()).trim();
  const thin = text.length < 400;
  const wall = WALL_HINTS.test(text.slice(0, 1500));
  if (!text || thin || wall) {
    return {
      ok: true,
      url,
      text: text.slice(0, MAX_CHARS),
      attempted: true,
      via: 'reader',
      status: res.status,
      blocked: true,
      note: 'الصفحة دي بتحتاج تسجيل دخول أو بتعتمد على JavaScript تقيل، فمقدرتش أقرا محتواها كامل. ابعتلي نصها أو سكرين شوت وأنا ألخصه.',
    };
  }

  return { ok: true, url, text: text.slice(0, MAX_CHARS), blocked: false };
}

