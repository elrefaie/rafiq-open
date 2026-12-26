// نافذة الإرسال الإنسانية: رفيق مابيبعتش إشعارات بالليل.
// التذكيرات اللي المستخدم طلبها بنفسه مستثناة، لأنها وقته هو.
import { partsInTz } from './time.js';

export const QUIET_START_HOUR = 22; // ١٠ بالليل
// النافذة بتبدأ ٧:٥٥ مش ٨:٠٠ بالظبط: أول تيك بعد بدايتها هو اللي بيبعت الدايجست،
// والتيك كل ١٠ دقايق، فالتأخير الأقصى ١٠ دقايق بدل ما يوصل لساعة.
export const QUIET_END_HOUR = 7; // ٧ الصبح
export const QUIET_END_MINUTE = 55;

// بيرجّع true لو الساعة الحالية جوه النافذة المسموح فيها بالإرسال.
export function inHumanWindow(now = new Date(), timezone = 'Africa/Cairo') {
  const { hour, minute } = partsInTz(now, timezone);
  if (hour >= QUIET_START_HOUR) return false;
  return hour * 60 + minute >= QUIET_END_HOUR * 60 + QUIET_END_MINUTE;
}

export function quietHoursLabel() {
  const start = `${QUIET_END_HOUR}:${String(QUIET_END_MINUTE).padStart(2, '0')}`;
  return `${start}–${QUIET_START_HOUR}:00`;
}
