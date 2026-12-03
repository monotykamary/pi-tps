import { describe, it, expect } from 'vitest';

/**
 * The completion clock on the exchange and compaction lines.
 *
 * Two things are pinned here, and they pull in opposite directions: the *hour
 * cycle* follows the locale, while the *separator* is always `:`. Locale
 * fidelity all the way down would render Finnish time as `14.23` (CLDR uses a
 * dot) and put the day-period marker before the hour in CJK. A status line
 * wants one glyph set for its numbers, so only the separator is overridden.
 *
 * Every case passes an explicit locale rather than inheriting the runtime's:
 * Node's default locale comes from `LC_ALL` → `LANG` at process start, so a
 * suite that assumed 24-hour output would flip on an en-US CI runner.
 */
describe('formatClockTime', () => {
  const mod = async () => import('../index.js');

  it('uses the locale 24-hour form, with a colon instead of the locale separator', async () => {
    const { formatClockTime } = await mod();
    const at = new Date(2026, 11, 3, 14, 23).getTime();
    // en-GB/de-DE/sv-SE already use ':'; fi-FI is the interesting one — CLDR
    // gives "14.23", we render "14:23".
    expect(formatClockTime(at, { locale: 'en-GB' })).toBe('14:23');
    expect(formatClockTime(at, { locale: 'de-DE' })).toBe('14:23');
    expect(formatClockTime(at, { locale: 'fi-FI' })).toBe('14:23');
  });

  it('uses the locale 12-hour form, with the marker separated by a plain space', async () => {
    const { formatClockTime } = await mod();
    const at = new Date(2026, 11, 3, 14, 23).getTime();
    const out = formatClockTime(at, { locale: 'en-US' });
    expect(out).toBe('2:23 PM');
    // ICU pads the marker with U+202F NARROW NO-BREAK SPACE in some versions,
    // which shows up as a stray character when the line is copied out of the
    // terminal. Asserting equality above catches it only if this ICU does it,
    // so check the absence explicitly.
    expect(out).not.toMatch(/[\u00a0\u202f]/);
  });

  it('keeps the day-period marker where the locale puts it (CJK: before the hour)', async () => {
    const { formatClockTime } = await mod();
    const at = new Date(2026, 11, 3, 14, 23).getTime();
    expect(formatClockTime(at, { locale: 'ja-JP', hour12: true })).toBe('午後2:23');
  });

  it('lets an explicit hour12 override the locale, both directions', async () => {
    const { formatClockTime } = await mod();
    const at = new Date(2026, 11, 3, 14, 23).getTime();
    expect(formatClockTime(at, { locale: 'en-US', hour12: false })).toBe('14:23');
    // Casing is the locale's too, and the two Englishes disagree: CLDR gives
    // en-US "PM" and en-GB "pm". Uppercasing here would be overriding the
    // locale after promising to follow it, for no gain in a dim status line.
    expect(formatClockTime(at, { locale: 'en-GB', hour12: true })).toBe('2:23 pm');
  });

  it('drops seconds — the field answers "idle for hours?", not sub-minute timing', async () => {
    const { formatClockTime } = await mod();
    const at = new Date(2026, 11, 3, 14, 23, 59, 999).getTime();
    expect(formatClockTime(at, { locale: 'en-GB' })).toBe('14:23');
  });

  it('with no clock argument, still renders a colon-joined time', async () => {
    const { formatClockTime } = await mod();
    // Runtime locale, so no assertion on 12 vs 24 — only on the one thing the
    // function guarantees everywhere: `:` between hour and minute.
    expect(formatClockTime(Date.now())).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('resolveClockFormat (PI_TPS_CLOCK)', () => {
  const mod = async () => import('../index.js');

  it('accepts 12/24 spellings as an explicit override', async () => {
    const { resolveClockFormat } = await mod();
    expect(resolveClockFormat('12')).toEqual({ hour12: true });
    expect(resolveClockFormat('12h')).toEqual({ hour12: true });
    expect(resolveClockFormat('AM/PM')).toEqual({ hour12: true });
    expect(resolveClockFormat(' 24 ')).toEqual({ hour12: false });
    expect(resolveClockFormat('24H')).toEqual({ hour12: false });
  });

  it('treats unset, "locale", and nonsense as "follow the locale"', async () => {
    const { resolveClockFormat } = await mod();
    expect(resolveClockFormat(undefined)).toEqual({});
    expect(resolveClockFormat('')).toEqual({});
    expect(resolveClockFormat('locale')).toEqual({});
    expect(resolveClockFormat('banana')).toEqual({});
  });
});
