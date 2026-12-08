/**
 * Date formatting through the platform (java.text.SimpleDateFormat / NSDateFormatter), because the
 * NativeScript JS engine has no `Intl`. Both read the same CLDR pattern letters. Formatters are
 * cached per pattern and zone, since creating them is the expensive part.
 */

import type { DatePattern, PatternFormatter } from '../format.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a java.text.SimpleDateFormat or an NSDateFormatter
const cache = new Map<string, any>();

function androidFormatter(pattern: string, timeZone?: string): java.text.SimpleDateFormat {
  const key = `${pattern}|${timeZone ?? ''}`;
  let f = cache.get(key) as java.text.SimpleDateFormat | undefined;
  if (!f) {
    f = new java.text.SimpleDateFormat(pattern, java.util.Locale.US);
    if (timeZone) {
      const tz = java.util.TimeZone.getTimeZone(timeZone);
      // getTimeZone answers GMT for names it does not know; treat that as an error so the caller falls back.
      if (tz.getID() === 'GMT' && timeZone !== 'GMT' && timeZone !== 'UTC') throw new Error(`Unknown time zone ${timeZone}`);
      f.setTimeZone(tz);
    }
    cache.set(key, f);
  }
  return f;
}

function iosFormatter(pattern: string, timeZone?: string): NSDateFormatter {
  const key = `${pattern}|${timeZone ?? ''}`;
  let f = cache.get(key) as NSDateFormatter | undefined;
  if (!f) {
    f = NSDateFormatter.new();
    f.locale = NSLocale.localeWithLocaleIdentifier('en_US');
    f.dateFormat = pattern;
    if (timeZone) {
      const tz = NSTimeZone.timeZoneWithName(timeZone);
      if (!tz) throw new Error(`Unknown time zone ${timeZone}`);
      f.timeZone = tz;
    }
    cache.set(key, f);
  }
  return f;
}

export const nativeDateFormatter: PatternFormatter = {
  format(ms: number, pattern: DatePattern, timeZone?: string): string {
    if (__ANDROID__) return String(androidFormatter(pattern, timeZone).format(new java.util.Date(ms)));
    return iosFormatter(pattern, timeZone).stringFromDate(new Date(ms));
  },
  deviceTimeZone(): string {
    if (__ANDROID__) return String(java.util.TimeZone.getDefault().getID());
    return NSTimeZone.localTimeZone.name;
  },
};
