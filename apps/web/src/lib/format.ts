/** Date, time and number formatting for display. Uses the browser's locale; event times use the event's zone. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function isSameDay(a: number, b: number): boolean {
  return dayStart(a) === dayStart(b);
}

/** Short relative time for feeds: "just now", "5m", "3h", "Yesterday", "Mon", "12 Mar", "12 Mar 2024". */
export function relativeTime(ms: number, now: number = Date.now()): string {
  const diff = now - ms;
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < 12 * HOUR || isSameDay(ms, now)) return `${Math.floor(diff / HOUR)}h`;
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY);
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(ms);
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' }).format(ms);
}

/** Full date and time, for `title` attributes and detail views. */
export function fullDateTime(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short', timeZone }).format(ms);
}

export function timeOfDay(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone }).format(ms);
}

/** Heading for a day of messages: "Today", "Yesterday", or "Monday, 2 December". */
export function dayLabel(ms: number, now: number = Date.now()): string {
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: sameYear ? undefined : 'numeric',
  }).format(ms);
}

function zoneName(ms: number, timeZone: string): string {
  const part = new Intl.DateTimeFormat(undefined, { timeZone, timeZoneName: 'short' })
    .formatToParts(ms)
    .find((p) => p.type === 'timeZoneName');
  return part?.value ?? timeZone;
}

function safeZone(timeZone: string): string | undefined {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/** When an event happens, in the event's own time zone: "Sat, 14 Dec · 10:00 AM – 12:00 PM PST". */
export function eventWhen(startsAt: number, endsAt: number, timeZone: string): string {
  const zone = safeZone(timeZone);
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone });
  const start = `${date.format(startsAt)} · ${timeOfDay(startsAt, zone)}`;
  const tz = zone ? ` ${zoneName(startsAt, zone)}` : '';
  if (!endsAt) return `${start}${tz}`;
  const endSameDay = date.format(startsAt) === date.format(endsAt);
  const end = endSameDay ? timeOfDay(endsAt, zone) : `${date.format(endsAt)} · ${timeOfDay(endsAt, zone)}`;
  return `${start} – ${end}${tz}`;
}

/** Month and day for the calendar badge on an event card, in the event's zone. */
export function eventBadge(startsAt: number, timeZone: string): { month: string; day: string } {
  const zone = safeZone(timeZone);
  return {
    month: new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: zone }).format(startsAt).toUpperCase(),
    day: new Intl.DateTimeFormat(undefined, { day: 'numeric', timeZone: zone }).format(startsAt),
  };
}

export function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${new Intl.NumberFormat().format(count)} ${count === 1 ? one : many}`;
}

/** How long ago, in words, for sentences: "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function timeAgo(ms: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ms);
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${plural(Math.floor(diff / MINUTE), 'minute')} ago`;
  if (diff < DAY) return `${plural(Math.floor(diff / HOUR), 'hour')} ago`;
  if (diff < 2 * DAY) return 'yesterday';
  if (diff < 30 * DAY) return `${plural(Math.floor(diff / DAY), 'day')} ago`;
  return `on ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' }).format(ms)}`;
}

/** Up to two initials for an avatar without a picture. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words[words.length - 1]!] : words.slice(0, 1);
  return letters.map((w) => [...w][0]!.toUpperCase()).join('') || '?';
}

/** "@alex.dogpark.space" for display. */
export function atHandle(handle: string): string {
  return `@${handle}`;
}

/** A value for `<input type="datetime-local">` showing `ms` in `timeZone`. */
export function toLocalInput(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/**
 * The instant a `datetime-local` value names in `timeZone` (the inverse of `toLocalInput`), or NaN
 * for an empty or malformed value. The zone's offset is found by formatting a guess and correcting
 * it, twice so a guess that lands across a daylight-saving change settles.
 */
export function fromLocalInput(value: string, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return NaN;
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const shown = toLocalInput(guess, timeZone);
    const s = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(shown)!;
    guess += wall - Date.UTC(+s[1]!, +s[2]! - 1, +s[3]!, +s[4]!, +s[5]!);
  }
  return guess;
}
