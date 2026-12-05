// Venue-local calendar maths. A "night" belongs to the calendar day it started on until
// NIGHT_ROLLOVER_HOURS after midnight, so a Saturday party is still "tonight" (and still
// on sale) at 02:00 on Sunday.

export const NIGHT_ROLLOVER_HOURS = 6;
export const DEFAULT_TIMEZONE = "Europe/Rome";

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parts(at: Date, tz: string): Record<string, number> {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(at)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

/** Calendar day (YYYY-MM-DD) in `tz` at instant `at`. */
export function calendarDay(at: Date, tz: string): string {
  const p = parts(at, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** The "nightlife day" in `tz`: the calendar day, rolled over at 06:00 instead of midnight. */
export function nightDay(now: Date, tz: string): string {
  return calendarDay(new Date(now.getTime() - NIGHT_ROLLOVER_HOURS * 3600_000), tz);
}

/** `at` plus N calendar months (UTC), clamped to the month's last day: 31 Jan + 1 month = 28 Feb. */
export function addMonths(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/** "March 2027" for a YYYY-MM month key. */
export function formatMonth(month: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${month}-15T12:00:00Z`));
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function isClockTime(v: unknown): v is string {
  return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

/** Offset of `tz` from UTC in minutes at instant `at`. */
function offsetMinutes(at: Date, tz: string): number {
  const p = parts(at, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** ISO-8601 timestamp with offset for a venue-local date + time, e.g. 2027-01-30T23:00:00+01:00. */
export function zonedIso(date: string, time: string, tz: string): string {
  const naive = new Date(`${date}T${time}:00Z`);
  let offset = offsetMinutes(naive, tz);
  // Second pass settles the offset around DST changes.
  offset = offsetMinutes(new Date(naive.getTime() - offset * 60_000), tz);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${date}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Human date for UI, formatted from the calendar day itself (no timezone shift). */
export function formatDay(date: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * An instant as people at the venue read it: "Thu 10 Dec 2026, 12:00 (CET)". Used for when a
 * sale opens. Format it on the server and pass the text on: time-zone names differ between
 * JavaScript engines, so the browser must not format it again.
 */
export function formatInstant(at: Date | string, tz: string, locale = "en-GB"): string {
  const d = new Date(at);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: tz, ...o });
  const day = part({ weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(d).replace(",", "");
  const time = part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const zone = part({ timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? tz;
  return `${day}, ${time} (${zone})`;
}
