import { describe, it, expect } from 'vitest';

/**
 * `formatClockTime` — the completion clock on the exchange and compaction lines.
 *
 * Every expectation builds its input from *local* Date components
 * (`new Date(y, m, d, hh, mm)`), so these tests hold in any timezone the suite
 * runs in: the function formats local time, and the input is local time. The
 * alternative — a fixed epoch — would pin the assertion to one TZ and fail on
 * a CI runner set to UTC.
 */
describe('formatClockTime', () => {
  const importFormatClockTime = async () => {
    const mod = await import('../index.js');
    return mod.formatClockTime;
  };

  it('formats 24-hour local time, zero-padded', async () => {
    const formatClockTime = await importFormatClockTime();
    expect(formatClockTime(new Date(2026, 11, 3, 14, 23).getTime())).toBe('14:23');
    expect(formatClockTime(new Date(2026, 11, 3, 9, 5).getTime())).toBe('09:05');
    expect(formatClockTime(new Date(2026, 11, 3, 0, 0).getTime())).toBe('00:00');
    expect(formatClockTime(new Date(2026, 11, 3, 23, 59).getTime())).toBe('23:59');
  });

  it('drops seconds — the field answers "idle for hours?", not sub-minute timing', async () => {
    const formatClockTime = await importFormatClockTime();
    expect(formatClockTime(new Date(2026, 11, 3, 14, 23, 59, 999).getTime())).toBe('14:23');
  });

  it("reads the local clock, not UTC (EET is two hours ahead — the point is the user's wall)", async () => {
    const formatClockTime = await importFormatClockTime();
    const epoch = Date.UTC(2026, 11, 3, 12, 0); // noon UTC
    const previousTz = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      expect(formatClockTime(epoch)).toBe('12:00');
      // Europe/Helsinki is UTC+2 in December; Node re-reads TZ on Date creation.
      process.env.TZ = 'Europe/Helsinki';
      expect(formatClockTime(epoch)).toBe('14:00');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});
