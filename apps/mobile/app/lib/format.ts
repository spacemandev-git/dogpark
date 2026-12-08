/**
 * Dates and numbers as people read them. Event times are shown in the event's own time zone (with
 * the zone named), everything else in the device's zone.
 *
 * NativeScript's JS engine has no `Intl` (V8 is built without i18n), so formatting goes through a
 * `PatternFormatter` that takes ICU/CLDR date patterns ("EEE, MMM d", "h:mm a", "zzz"). The app
 * installs the platform one (`native/dates.ts`: SimpleDateFormat / NSDateFormatter); tests and any
 * runtime with `Intl` use the fallback below.
 */

export type DatePattern = 'EEE, MMM d' | 'EEEE' | 'MMM d' | 'MMM' | 'd' | 'h:mm a' | 'zzz' | 'yyyy-MM-dd' | 'HH:mm' | 'Z';

export interface PatternFormatter {
  format(ms: number, pattern: DatePattern, timeZone?: string): string;
  deviceTimeZone(): string;
}

const INTL_OPTIONS: Record<Exclude<DatePattern, 'zzz' | 'yyyy-MM-dd' | 'HH:mm' | 'Z'>, Intl.DateTimeFormatOptions> = {
  'EEE, MMM d': { weekday: 'short', month: 'short', day: 'numeric' },
  EEEE: { weekday: 'long' },
  'MMM d': { month: 'short', day: 'numeric' },
  MMM: { month: 'short' },
  d: { day: 'numeric' },
  'h:mm a': { hour: 'numeric', minute: '2-digit' },
};

/** Fallback for runtimes with Intl (Bun in tests). */
export const intlFormatter: PatternFormatter = {
  format(ms, pattern, timeZone) {
    const tz = timeZone ? { timeZone } : {};
    const date = new Date(ms);
    const parts = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...o, ...tz }).formatToParts(date);
    if (pattern === 'zzz') return parts({ timeZoneName: 'short' }).find((p) => p.type === 'timeZoneName')?.value ?? '';
    if (pattern === 'Z') return parts({ timeZoneName: 'longOffset' }).find((p) => p.type === 'timeZoneName')?.value ?? '';
    if (pattern === 'HH:mm') {
      const p = parts({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
      return `${get('hour')}:${get('minute')}`;
    }
    if (pattern === 'yyyy-MM-dd') {
      const p = parts({ year: 'numeric', month: '2-digit', day: '2-digit' });
      const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
      return `${get('year')}-${get('month')}-${get('day')}`;
    }
    return new Intl.DateTimeFormat('en-US', { ...INTL_OPTIONS[pattern], ...tz }).format(date);
  },
  deviceTimeZone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  },
};

let formatter: PatternFormatter = intlFormatter;

export function setDateFormatter(f: PatternFormatter): void {
  formatter = f;
}

function fmt(ms: number, pattern: DatePattern, timeZone?: string): string {
  try {
    return formatter.format(ms, pattern, timeZone);
  } catch {
    // An unknown zone name from another app's record: fall back to the device's zone.
    return formatter.format(ms, pattern);
  }
}

export function deviceTimeZone(): string {
  try {
    return formatter.deviceTimeZone();
  } catch {
    return 'UTC';
  }
}

/** "Sun, Dec 13 · 10:00 AM – 12:00 PM PST", in the event's zone. */
export function eventWhen(startsAt: number, endsAt: number, timeZone: string): string {
  const day = fmt(startsAt, 'EEE, MMM d', timeZone);
  const start = fmt(startsAt, 'h:mm a', timeZone);
  const zone = fmt(startsAt, 'zzz', timeZone);
  if (!endsAt) return `${day} · ${start} ${zone}`;
  const sameDay = fmt(endsAt, 'yyyy-MM-dd', timeZone) === fmt(startsAt, 'yyyy-MM-dd', timeZone);
  const end = sameDay ? fmt(endsAt, 'h:mm a', timeZone) : `${fmt(endsAt, 'EEE, MMM d', timeZone)}, ${fmt(endsAt, 'h:mm a', timeZone)}`;
  return `${day} · ${start} – ${end} ${zone}`;
}

/** Whether the event's zone differs from the device's at that moment, so the UI can say so. */
export function zoneDiffers(timeZone: string, at: number): boolean {
  return fmt(at, 'Z', timeZone) !== fmt(at, 'Z', deviceTimeZone());
}

/** Minutes east of UTC for a zone at an instant. Accepts "-0800" (ICU) and "GMT-08:00" (Intl). */
export function offsetMinutes(ms: number, timeZone: string): number {
  const m = /([+-])(\d{2}):?(\d{2})/.exec(fmt(ms, 'Z', timeZone));
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** A date and time as read on a wall clock in some zone. Month is 1–12. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function toWallClock(ms: number, timeZone: string): WallClock {
  const [year, month, day] = fmt(ms, 'yyyy-MM-dd', timeZone).split('-').map(Number);
  const [hour, minute] = fmt(ms, 'HH:mm', timeZone).split(':').map(Number);
  return { year: year!, month: month!, day: day!, hour: hour!, minute: minute! };
}

/**
 * The instant a wall-clock time in `timeZone` names. Event times are entered in the event's zone,
 * which need not be the device's. The second pass settles times near a daylight-saving change.
 */
export function fromWallClock(w: WallClock, timeZone: string): number {
  const naive = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  const first = naive - offsetMinutes(naive, timeZone) * 60_000;
  return naive - offsetMinutes(first, timeZone) * 60_000;
}

/** Month and day for an event's date tile: { month: "DEC", day: "13" }. */
export function dateTile(ms: number, timeZone: string): { month: string; day: string } {
  return { month: fmt(ms, 'MMM', timeZone).toUpperCase(), day: fmt(ms, 'd', timeZone) };
}

export function clockTime(ms: number): string {
  return fmt(ms, 'h:mm a');
}

/** "Today", "Yesterday", the weekday within a week, then "Mon, Nov 24". */
export function dayLabel(ms: number, now = Date.now()): string {
  const startOf = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((startOf(now) - startOf(ms)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return fmt(ms, 'EEEE');
  return fmt(ms, 'EEE, MMM d');
}

/** "now", "5m", "3h", "2d", then a date. Short, for list rows. */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return fmt(ms, 'MMM d');
}

/** `ago` for the middle of a sentence: "just now", "5m ago", "on Mar 3". */
export function agoPhrase(ms: number, now = Date.now()): string {
  const short = ago(ms, now);
  if (short === 'now') return 'just now';
  return /^\d/.test(short) ? `${short} ago` : `on ${short}`;
}

/** 1234567 as "1,234,567" without Intl. */
export function formatCount(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** When something set for later ends, in the device's zone: "5:00 PM", "tomorrow at 5:00 PM", "Tue, Dec 15 at 5:00 PM". */
export function untilLabel(ms: number, now = Date.now()): string {
  const startOf = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((startOf(ms) - startOf(now)) / 86_400_000);
  const time = fmt(ms, 'h:mm a');
  if (days <= 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  return `${fmt(ms, 'EEE, MMM d')} at ${time}`;
}
