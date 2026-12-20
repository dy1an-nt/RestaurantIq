import { execFileSync } from 'child_process';
import path from 'path';
import { toUtcDateString, utcDateDaysAgo, utcDaysAgo } from '../dates';

describe('lib/dates', () => {
  it('formats the UTC calendar date', () => {
    expect(toUtcDateString(new Date('2026-03-01T23:59:59.999Z'))).toBe('2026-03-01');
    expect(toUtcDateString(new Date('2026-03-02T00:00:00.000Z'))).toBe('2026-03-02');
  });

  it('steps back whole UTC days, keeping the time of day', () => {
    const now = new Date('2026-03-10T15:30:00.000Z');
    expect(utcDaysAgo(0, now).toISOString()).toBe('2026-03-10T15:30:00.000Z');
    expect(utcDaysAgo(10, now).toISOString()).toBe('2026-02-28T15:30:00.000Z');
  });

  it('crosses month and leap-day boundaries', () => {
    const now = new Date('2028-03-01T00:30:00.000Z');
    expect(utcDateDaysAgo(1, now)).toBe('2028-02-29');
    expect(utcDateDaysAgo(30, now)).toBe('2028-01-31');
  });

  it('defaults to the current instant', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-04T12:00:00.000Z'));
    try {
      expect(utcDateDaysAgo(0)).toBe('2026-07-04');
      expect(utcDateDaysAgo(7)).toBe('2026-06-27');
    } finally {
      jest.useRealTimers();
    }
  });

  // TZ is read when the process starts, so each zone runs in a child process.
  // Each instant falls on a different local calendar day than its UTC date:
  // 03:00 UTC is the previous evening in Los Angeles, and 12:00 UTC is
  // already the next morning in Kiritimati (UTC+14).
  it.each([
    ['America/Los_Angeles', '2026-03-10T03:00:00.000Z'],
    ['Pacific/Kiritimati', '2026-03-10T12:00:00.000Z'],
  ])(
    'gives the same dates when the server runs in %s',
    (tz, instant) => {
      const script = `
        const { toUtcDateString, utcDateDaysAgo } = require(${JSON.stringify(path.join(__dirname, '..', 'dates'))});
        const now = new Date(${JSON.stringify(instant)});
        const local = new Date(now);
        local.setDate(local.getDate() - 30);
        process.stdout.write(JSON.stringify({
          localDay: local.getDate(),
          from: utcDateDaysAgo(30, now),
          today: toUtcDateString(now),
        }));
      `;
      const out = execFileSync(
        process.execPath,
        ['-r', 'ts-node/register/transpile-only', '-e', script],
        { env: { ...process.env, TZ: tz }, encoding: 'utf8' },
      );
      const result = JSON.parse(out.trim().split('\n').pop() as string);

      expect(result.localDay).not.toBe(8); // local-time math lands on another day
      expect(result.from).toBe('2026-02-08');
      expect(result.today).toBe('2026-03-10');
    },
    20000,
  );
});
