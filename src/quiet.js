// The humane sending window: Rafiq does not send notifications at night.
// Reminders the user asked for themselves are exempt, because they chose the time.
import { partsInTz } from './time.js';

export const QUIET_START_HOUR = 22; // 10 pm
// The window ends at 7 rather than exactly 8: the first tick after it ends is what sends the digest,
// and the tick runs every 10 minutes, so the worst delay is 10 minutes instead of an hour.
export const QUIET_END_HOUR = 7; // 7 am
export const QUIET_END_MINUTE = 55;

// Returns true if the current hour is inside the window where sending is allowed.
export function inHumanWindow(now = new Date(), timezone = 'Africa/Cairo') {
  const { hour, minute } = partsInTz(now, timezone);
  if (hour >= QUIET_START_HOUR) return false;
  return hour * 60 + minute >= QUIET_END_HOUR * 60 + QUIET_END_MINUTE;
}

export function quietHoursLabel() {
  const start = `${QUIET_END_HOUR}:${String(QUIET_END_MINUTE).padStart(2, '0')}`;
  return `${start}–${QUIET_START_HOUR}:00`;
}
