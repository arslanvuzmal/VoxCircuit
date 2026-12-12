/**
 * Business-hours arithmetic for SLA clocks.
 *
 * SLA targets such as "first response within 4 business hours" only make sense
 * in the business's own time zone, with its opening hours and public holidays.
 * Everything here is pure and DST-safe: local wall-clock windows are converted
 * to UTC instants with the IANA time-zone database built into `Intl`.
 */

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday, as in Date#getUTCDay

export interface OpeningWindow {
  /** Local start time, "HH:MM" (24h). */
  start: string;
  /** Local end time, "HH:MM" (24h). "24:00" closes at midnight. */
  end: string;
}

export interface BusinessCalendar {
  timeZone: string;
  /** Opening windows per weekday. A missing or empty day is closed. */
  weekly: Partial<Record<Weekday, OpeningWindow[]>>;
  /** Closed local dates, "YYYY-MM-DD". */
  holidays?: string[];
}

/** Monday to Friday, 09:00 to 17:00. */
export function standardCalendar(timeZone: string, holidays: string[] = []): BusinessCalendar {
  const day = [{ start: '09:00', end: '17:00' }];
  return { timeZone, weekly: { 1: day, 2: day, 3: day, 4: day, 5: day }, holidays };
}

/** Open around the clock (for 24/7 support tiers). */
export function alwaysOpenCalendar(timeZone = 'UTC'): BusinessCalendar {
  const day = [{ start: '00:00', end: '24:00' }];
  return { timeZone, weekly: { 0: day, 1: day, 2: day, 3: day, 4: day, 5: day, 6: day } };
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Throws a RangeError for unknown IANA zone names. */
export function assertTimeZone(timeZone: string): void {
  formatter(timeZone);
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localParts(instant: number, timeZone: string): LocalParts {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Offset of `timeZone` from UTC at `instant`, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const p = localParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** UTC instant of a local wall-clock time. Times skipped by a DST jump move forward. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wall - offsetAt(wall, timeZone);
  const corrected = wall - offsetAt(guess, timeZone);
  if (corrected !== guess) guess = corrected;
  return guess;
}

function parseClock(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new RangeError(`Invalid time "${value}", expected HH:MM`);
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (minutes > 24 * 60 || Number(match[2]) > 59) throw new RangeError(`Invalid time "${value}"`);
  return minutes;
}

function isoDate(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Open intervals [start, end) in UTC milliseconds for one local calendar date. */
function windowsForLocalDate(
  y: number,
  m: number,
  d: number,
  calendar: BusinessCalendar
): Array<[number, number]> {
  if (calendar.holidays?.includes(isoDate(y, m, d))) return [];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay() as Weekday;
  const windows = calendar.weekly[weekday] ?? [];
  return windows
    .map(w => {
      const s = parseClock(w.start);
      const e = parseClock(w.end);
      if (e <= s) throw new RangeError(`Window ${w.start}-${w.end} must end after it starts`);
      const start = zonedTimeToUtc(y, m, d, Math.floor(s / 60), s % 60, calendar.timeZone);
      const end =
        e === 24 * 60
          ? zonedTimeToUtc(y, m, d + 1, 0, 0, calendar.timeZone)
          : zonedTimeToUtc(y, m, d, Math.floor(e / 60), e % 60, calendar.timeZone);
      return [start, end] as [number, number];
    })
    .sort((a, b) => a[0] - b[0]);
}

function* openIntervalsFrom(start: number, calendar: BusinessCalendar, maxDays = 800) {
  const p = localParts(start, calendar.timeZone);
  let cursor = Date.UTC(p.year, p.month - 1, p.day);
  for (let i = 0; i < maxDays; i++, cursor += DAY) {
    const d = new Date(cursor);
    for (const [s, e] of windowsForLocalDate(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      calendar
    )) {
      if (e > start) yield [Math.max(s, start), e] as [number, number];
    }
  }
}

/** The instant `minutes` business minutes after `start`. */
export function addBusinessMinutes(start: Date, minutes: number, calendar: BusinessCalendar): Date {
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new RangeError('minutes must be a non-negative number');
  }
  let remaining = minutes * MINUTE;
  for (const [s, e] of openIntervalsFrom(start.getTime(), calendar)) {
    if (remaining <= e - s) return new Date(s + remaining);
    remaining -= e - s;
  }
  throw new RangeError('Calendar has no open hours in the next 800 days');
}

/** Business minutes elapsed between two instants (0 if `to` is not after `from`). */
export function businessMinutesBetween(from: Date, to: Date, calendar: BusinessCalendar): number {
  const end = to.getTime();
  if (end <= from.getTime()) return 0;
  let total = 0;
  for (const [s, e] of openIntervalsFrom(from.getTime(), calendar)) {
    if (s >= end) break;
    total += Math.min(e, end) - s;
  }
  return Math.round(total / MINUTE);
}

/** Whether the business is open at `instant`. */
export function isOpenAt(instant: Date, calendar: BusinessCalendar): boolean {
  const t = instant.getTime();
  const first = openIntervalsFrom(t, calendar).next();
  return !first.done && first.value[0] === t;
}
