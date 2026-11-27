/**
 * Time handling. Everything is stored as UTC ISO strings (`toISOString()`),
 * displayed in the local IANA zone. Only two input forms are accepted:
 *   - strict ISO 8601 with an explicit offset: 2026-11-28T15:00:00+01:00 (or Z)
 *   - explicit relative: +30m, +2h, +1d, +1w
 * Natural-language parsing is the assistant's job, never the CLI's.
 */
import { invalid } from './errors.js';

export function localTimeZone(): string {
  return process.env.TZ && process.env.TZ !== '' && isValidTimeZone(process.env.TZ)
    ? process.env.TZ
    : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of an instant in a zone. */
export function wallTimeOf(date: Date, tz: string): WallTime {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour! === 24 ? 0 : out.hour!,
    minute: out.minute!,
    second: out.second!,
  };
}

/** UTC offset (minutes east of UTC) of a zone at a given instant. */
export function offsetMinutesAt(date: Date, tz: string): number {
  const w = wallTimeOf(date, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

/**
 * Convert a local wall time to an instant, using the same disambiguation as
 * Temporal's "compatible": in a DST overlap pick the earlier instant, in a
 * DST gap shift forward by the gap length (02:30 → 03:30).
 */
export function wallTimeToDate(w: WallTime, tz: string): Date {
  const naive = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const before = offsetMinutesAt(new Date(naive - 36 * 3600_000), tz);
  const after = offsetMinutesAt(new Date(naive + 36 * 3600_000), tz);
  const candidates: number[] = [];
  for (const off of new Set([before, after])) {
    const t = naive - off * 60000;
    if (offsetMinutesAt(new Date(t), tz) === off) candidates.push(t);
  }
  if (candidates.length > 0) return new Date(Math.min(...candidates));
  // Gap: interpret with the pre-transition offset, which lands after the gap.
  return new Date(naive - before * 60000);
}

function pad(n: number, len = 2): string {
  return String(Math.abs(n)).padStart(len, '0');
}

export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const m = Math.abs(minutes);
  return `${sign}${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** 2026-11-28T15:00:00+01:00 */
export function toLocalIso(date: Date, tz: string = localTimeZone()): string {
  const w = wallTimeOf(date, tz);
  const off = offsetMinutesAt(date, tz);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}${formatOffset(off)}`;
}

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
const REL_RE = /^\+(\d{1,6})(m|h|d|w)$/;

export function isRelative(input: string): boolean {
  return REL_RE.test(input.trim());
}

/**
 * Parse a time argument. Relative forms are resolved against `now`:
 * m/h are exact durations; d/w add calendar days keeping the local wall-clock
 * time (so +1d across a DST change is still "same time tomorrow").
 */
export function parseTimeInput(input: string, now: Date, tz: string = localTimeZone()): Date {
  const s = input.trim();
  const rel = REL_RE.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!;
    if (n <= 0) throw invalid(`relative time must be positive: "${input}"`);
    const maxByUnit: Record<string, number> = { m: 60 * 24 * 3660, h: 24 * 3660, d: 3660, w: 523 };
    if (n > maxByUnit[unit]!) throw invalid(`relative time too large (max ~10 years): "${input}"`);
    // Relative results are truncated to the whole minute: the timer ticks on minute
    // boundaries, so "+2m" at 00:16:25 → 00:18:00 fires at 00:18 as displayed.
    const floorMin = (t: number) => new Date(Math.floor(t / 60_000) * 60_000);
    if (unit === 'm') return floorMin(now.getTime() + n * 60_000);
    if (unit === 'h') return floorMin(now.getTime() + n * 3_600_000);
    const days = unit === 'd' ? n : n * 7;
    const w = wallTimeOf(now, tz);
    const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
    return wallTimeToDate(
      {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: w.hour,
        minute: w.minute,
        second: 0,
      },
      tz,
    );
  }

  const m = ISO_RE.exec(s);
  if (!m) {
    throw invalid(
      `invalid time "${input}": use ISO 8601 with offset (e.g. 2026-11-28T15:00:00+01:00) or relative (+30m, +2h, +1d, +1w)`,
    );
  }
  const [, Y, Mo, D, h, mi, sec = '0', ms = '0', off] = m;
  const year = Number(Y), month = Number(Mo), day = Number(D);
  const hour = Number(h), minute = Number(mi), second = Number(sec);
  if (month < 1 || month > 12) throw invalid(`invalid month in "${input}"`);
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > dim) throw invalid(`invalid day in "${input}"`);
  if (hour > 23 || minute > 59 || second > 59) throw invalid(`invalid time of day in "${input}"`);
  let offMin = 0;
  if (off !== 'Z') {
    const sign = off![0] === '-' ? -1 : 1;
    const oh = Number(off!.slice(1, 3));
    const om = Number(off!.slice(4, 6));
    if (oh > 14 || om > 59) throw invalid(`invalid UTC offset in "${input}"`);
    offMin = sign * (oh * 60 + om);
  }
  const t = Date.UTC(year, month - 1, day, hour, minute, second, Number(ms.padEnd(3, '0'))) - offMin * 60000;
  return new Date(t);
}

/** Canonical storage form. */
export function toStored(date: Date): string {
  return date.toISOString();
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayNumber(w: WallTime): number {
  return Math.floor(Date.UTC(w.year, w.month - 1, w.day) / 86400_000);
}

export function hhmm(date: Date, tz: string = localTimeZone()): string {
  const w = wallTimeOf(date, tz);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/** Compact human form: "today 15:00", "tomorrow 09:00", "Mon 30 Nov 09:00", "Mon 30 Nov 2027 09:00". */
export function formatHuman(date: Date, now: Date, tz: string = localTimeZone()): string {
  const w = wallTimeOf(date, tz);
  const n = wallTimeOf(now, tz);
  const diff = dayNumber(w) - dayNumber(n);
  const time = `${pad(w.hour)}:${pad(w.minute)}`;
  if (diff === 0) return `today ${time}`;
  if (diff === 1) return `tomorrow ${time}`;
  if (diff === -1) return `yesterday ${time}`;
  const wd = WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()]!.slice(0, 3);
  const year = w.year !== n.year ? ` ${w.year}` : '';
  return `${wd} ${w.day} ${MONTHS[w.month - 1]}${year} ${time}`;
}

/** "in 2h 15m" / "3d ago" */
export function formatRelative(date: Date, now: Date): string {
  let ms = date.getTime() - now.getTime();
  const past = ms < 0;
  ms = Math.abs(ms);
  const mins = Math.round(ms / 60000);
  let s: string;
  if (mins < 1) return 'now';
  if (mins < 60) s = `${mins}m`;
  else if (mins < 24 * 60) {
    const h = Math.floor(mins / 60), m = mins % 60;
    s = m ? `${h}h ${m}m` : `${h}h`;
  } else {
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60);
    s = h ? `${d}d ${h}h` : `${d}d`;
  }
  return past ? `${s} ago` : `in ${s}`;
}

/** Start/end instants of the local calendar day containing `date`. */
export function localDayBounds(date: Date, tz: string = localTimeZone()): { start: Date; end: Date } {
  const w = wallTimeOf(date, tz);
  const start = wallTimeToDate({ ...w, hour: 0, minute: 0, second: 0 }, tz);
  const next = new Date(Date.UTC(w.year, w.month - 1, w.day + 1));
  const end = wallTimeToDate(
    { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0, second: 0 },
    tz,
  );
  return { start, end };
}

/**
 * Resolve an offset-less local wall time (YYYY-MM-DDTHH:MM[:SS]) to an ISO string
 * with the correct DST-aware offset. Only used by `remind now --local`, never as
 * a time input for add/snooze/reschedule.
 */
export function resolveLocalWallTime(input: string, tz: string = localTimeZone()): { local_iso: string; utc: string; adjusted_for_dst_gap: boolean } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input.trim());
  if (!m) throw invalid(`--local expects YYYY-MM-DDTHH:MM (no offset), got "${input}"`);
  const w: WallTime = {
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
    hour: Number(m[4]), minute: Number(m[5]), second: Number(m[6] ?? 0),
  };
  // Validate via the strict parser using a dummy offset.
  parseTimeInput(`${input.trim().length === 16 ? input.trim() + ':00' : input.trim()}Z`, new Date(), tz);
  const d = wallTimeToDate(w, tz);
  const back = wallTimeOf(d, tz);
  return { local_iso: toLocalIso(d, tz), utc: d.toISOString(), adjusted_for_dst_gap: back.hour !== w.hour || back.minute !== w.minute };
}

export interface NowInfo {
  now_local: string;
  now_utc: string;
  timezone: string;
  utc_offset: string;
  offset_minutes: number;
  weekday: string;
  date_local: string;
  time_local: string;
  tomorrow_local_date: string;
}

export function nowInfo(now: Date, tz: string = localTimeZone()): NowInfo {
  const w = wallTimeOf(now, tz);
  const off = offsetMinutesAt(now, tz);
  const t = new Date(Date.UTC(w.year, w.month - 1, w.day + 1));
  return {
    now_local: toLocalIso(now, tz),
    now_utc: now.toISOString(),
    timezone: tz,
    utc_offset: formatOffset(off),
    offset_minutes: off,
    weekday: WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()]!,
    date_local: `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`,
    time_local: `${pad(w.hour)}:${pad(w.minute)}`,
    tomorrow_local_date: `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
  };
}
