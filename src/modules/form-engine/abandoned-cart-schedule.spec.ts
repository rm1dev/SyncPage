import {
  getCutoffWindow,
  getLatestPassedCutoff,
  listPendingCutoffs,
  parseCutoffTime,
  zonedWallTimeToUtc,
} from './abandoned-cart-schedule';

describe('abandoned-cart-schedule', () => {
  const TZ = 'Asia/Tehran'; // UTC+03:30

  it('parses valid HH:MM cutoff times and falls back to 03:30', () => {
    expect(parseCutoffTime('03:30')).toEqual({ hour: 3, minute: 30 });
    expect(parseCutoffTime('23:59')).toEqual({ hour: 23, minute: 59 });
    expect(parseCutoffTime('invalid')).toEqual({ hour: 3, minute: 30 });
    expect(parseCutoffTime('25:00')).toEqual({ hour: 3, minute: 30 });
  });

  it('maps Tehran 03:30 wall clock to 00:00 UTC and places both examples in the same 9 Dey window', () => {
    // 8 Dey 1405 = 2026-12-29, 9 Dey 1405 = 2026-12-30
    const window = getCutoffWindow('2026-12-30', TZ, 3, 30);
    expect(window.windowStart.toISOString()).toBe('2026-12-29T00:00:00.000Z');
    expect(window.windowEnd.toISOString()).toBe('2026-12-30T00:00:00.000Z');

    // Example 1: 8 Dey 17:30 Tehran = 2026-12-29T14:00:00Z
    const ex1 = zonedWallTimeToUtc(2026, 12, 29, 17, 30, TZ);
    expect(ex1.getTime()).toBeGreaterThanOrEqual(window.windowStart.getTime());
    expect(ex1.getTime()).toBeLessThan(window.windowEnd.getTime());

    // Example 2: 9 Dey 02:00 Tehran = 2026-12-29T22:30:00Z
    const ex2 = zonedWallTimeToUtc(2026, 12, 30, 2, 0, TZ);
    expect(ex2.getTime()).toBeGreaterThanOrEqual(window.windowStart.getTime());
    expect(ex2.getTime()).toBeLessThan(window.windowEnd.getTime());

    // Exact boundary 9 Dey 03:30 Tehran belongs to the next day (10 Dey) window
    const boundary = zonedWallTimeToUtc(2026, 12, 30, 3, 30, TZ);
    expect(boundary.getTime()).toBe(window.windowEnd.getTime());
  });

  it('respects grace period when computing the latest passed cutoff', () => {
    const beforeGrace = new Date('2026-12-30T00:00:10.000Z'); // 03:30:10 Tehran
    expect(
      getLatestPassedCutoff(beforeGrace, TZ, 3, 30, 30_000).cutoffKey,
    ).toBe('2026-12-29');

    const afterGrace = new Date('2026-12-30T00:00:30.000Z'); // 03:30:30 Tehran
    expect(getLatestPassedCutoff(afterGrace, TZ, 3, 30, 30_000).cutoffKey).toBe(
      '2026-12-30',
    );
  });

  it('lists pending cutoffs and caps catchup to maxDays', () => {
    expect(listPendingCutoffs('2026-12-30', '2026-12-30')).toEqual([]);
    expect(listPendingCutoffs('2026-12-28', '2026-12-30')).toEqual([
      '2026-12-29',
      '2026-12-30',
    ]);
    expect(listPendingCutoffs('2026-12-01', '2026-12-15', 3)).toEqual([
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
    ]);
  });
});
