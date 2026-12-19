export const DEFAULT_ABANDONED_CART_TIMEZONE = 'Asia/Tehran';
export const DEFAULT_ABANDONED_CART_CUTOFF_TIME = '03:30';

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface CutoffWindow {
  cutoffKey: string;
  windowStart: Date;
  windowEnd: Date;
}

export function parseCutoffTime(raw?: string): {
  hour: number;
  minute: number;
} {
  if (!raw || typeof raw !== 'string') {
    return { hour: 3, minute: 30 };
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) {
    return { hour: 3, minute: 30 };
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return { hour: 3, minute: 30 };
  }
  return { hour, minute };
}

export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  const hour = lookup('hour');
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour: hour === 24 ? 0 : hour,
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

export function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = targetMs;
  for (let i = 0; i < 3; i++) {
    const actual = getZonedParts(new Date(guessMs), timeZone);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const diff = targetMs - actualAsUtcMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}

export function shiftCalendarDay(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

export function formatDateKey(
  year: number,
  month: number,
  day: number,
): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseDateKey(key: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!match) {
    throw new Error(`Invalid cutoff date key: ${key}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

export function getCutoffWindow(
  cutoffKey: string,
  timeZone: string,
  hour: number,
  minute: number,
): CutoffWindow {
  const { year, month, day } = parseDateKey(cutoffKey);
  const windowEnd = zonedWallTimeToUtc(
    year,
    month,
    day,
    hour,
    minute,
    timeZone,
  );
  const prev = shiftCalendarDay(year, month, day, -1);
  const windowStart = zonedWallTimeToUtc(
    prev.year,
    prev.month,
    prev.day,
    hour,
    minute,
    timeZone,
  );
  return { cutoffKey, windowStart, windowEnd };
}

export function getLatestPassedCutoff(
  now: Date,
  timeZone: string,
  hour: number,
  minute: number,
  graceMs = 30_000,
): CutoffWindow {
  const p = getZonedParts(now, timeZone);
  const todayCutoff = zonedWallTimeToUtc(
    p.year,
    p.month,
    p.day,
    hour,
    minute,
    timeZone,
  );
  const chosen =
    now.getTime() >= todayCutoff.getTime() + graceMs
      ? { year: p.year, month: p.month, day: p.day }
      : shiftCalendarDay(p.year, p.month, p.day, -1);
  return getCutoffWindow(
    formatDateKey(chosen.year, chosen.month, chosen.day),
    timeZone,
    hour,
    minute,
  );
}

export function listPendingCutoffs(
  lastProcessedKey: string,
  latestPassedKey: string,
  maxDays = 7,
): string[] {
  if (latestPassedKey <= lastProcessedKey) {
    return [];
  }
  const latest = parseDateKey(latestPassedKey);
  const last = parseDateKey(lastProcessedKey);
  const minAllowed = shiftCalendarDay(
    latest.year,
    latest.month,
    latest.day,
    -(maxDays - 1),
  );
  const minAllowedKey = formatDateKey(
    minAllowed.year,
    minAllowed.month,
    minAllowed.day,
  );

  let cursor = shiftCalendarDay(last.year, last.month, last.day, 1);
  let cursorKey = formatDateKey(cursor.year, cursor.month, cursor.day);
  if (cursorKey < minAllowedKey) {
    cursor = minAllowed;
    cursorKey = minAllowedKey;
  }

  const keys: string[] = [];
  while (cursorKey <= latestPassedKey) {
    keys.push(cursorKey);
    cursor = shiftCalendarDay(cursor.year, cursor.month, cursor.day, 1);
    cursorKey = formatDateKey(cursor.year, cursor.month, cursor.day);
  }
  return keys;
}
