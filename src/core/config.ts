import type { DB } from '../storage/db.js';
import { getMeta, setMeta } from '../storage/db.js';
import { invalid } from './errors.js';
import { localTimeZone, parseTimeInput, wallTimeOf, wallTimeToDate } from './time.js';

/**
 * Snooze presets are the snooze buttons on notifications. A preset is a relative
 * interval ("15m", "2h", "1d", "1w") or "tomorrow" (09:00 local the next day).
 */
export const DEFAULT_SNOOZE_PRESETS = ['1h', 'tomorrow'];
export const MAX_SNOOZE_PRESETS = 4;
const KEY = 'snooze_presets';

export function normalizePreset(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'tomorrow') return s;
  const m = /^\+?(\d{1,4})(m|h|d|w)$/.exec(s);
  if (!m || Number(m[1]) <= 0) {
    throw invalid(`invalid snooze preset "${raw}": use e.g. 10m, 30m, 1h, 3h, 1d, 1w or tomorrow`);
  }
  return `${Number(m[1])}${m[2]}`;
}

export function parsePresetList(raw: string): string[] {
  const list = raw.split(/[,\s]+/).filter(Boolean).map(normalizePreset);
  const unique = [...new Set(list)];
  if (unique.length === 0) throw invalid('give at least one snooze preset, e.g. 15m,1h,tomorrow');
  if (unique.length > MAX_SNOOZE_PRESETS) throw invalid(`at most ${MAX_SNOOZE_PRESETS} snooze presets`);
  return unique;
}

export function presetLabel(p: string): string {
  return p === 'tomorrow' ? 'Tomorrow 9:00' : `Snooze ${p}`;
}

export function resolvePreset(p: string, now: Date, tz: string = localTimeZone()): Date {
  const preset = normalizePreset(p);
  if (preset === 'tomorrow') {
    const w = wallTimeOf(now, tz);
    const next = new Date(Date.UTC(w.year, w.month - 1, w.day + 1));
    return wallTimeToDate(
      { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 9, minute: 0, second: 0 },
      tz,
    );
  }
  return parseTimeInput(`+${preset}`, now, tz);
}

export function getSnoozePresets(db: DB): string[] {
  const raw = getMeta(db, KEY);
  if (!raw) return [...DEFAULT_SNOOZE_PRESETS];
  try {
    return parsePresetList(raw);
  } catch {
    return [...DEFAULT_SNOOZE_PRESETS];
  }
}

export function setSnoozePresets(db: DB, presets: string[] | null): string[] {
  if (presets === null) {
    db.prepare('DELETE FROM meta WHERE key = ?').run(KEY);
    return [...DEFAULT_SNOOZE_PRESETS];
  }
  setMeta(db, KEY, presets.join(','));
  return presets;
}

/**
 * How long a (non-critical) notification stays on screen. Missed reminders are critical and
 * stay until dismissed. Notification servers may cap it (Omarchy: 30 s).
 */
export const DEFAULT_DISPLAY_SECONDS = 20;
const DISPLAY_KEY = 'display_seconds';

export function parseDisplaySeconds(raw: string): number {
  const m = /^(\d{1,3})\s*s?$/i.exec(raw.trim());
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(n) || n < 3 || n > 120) throw invalid(`invalid display time "${raw}": use seconds between 3 and 120, e.g. 10s`);
  return n;
}

export function getDisplaySeconds(db: DB): number {
  const raw = getMeta(db, DISPLAY_KEY);
  try { return raw ? parseDisplaySeconds(raw) : DEFAULT_DISPLAY_SECONDS; } catch { return DEFAULT_DISPLAY_SECONDS; }
}

export function setDisplaySeconds(db: DB, seconds: number | null): number {
  if (seconds === null) {
    db.prepare('DELETE FROM meta WHERE key = ?').run(DISPLAY_KEY);
    return DEFAULT_DISPLAY_SECONDS;
  }
  setMeta(db, DISPLAY_KEY, String(seconds));
  return seconds;
}
