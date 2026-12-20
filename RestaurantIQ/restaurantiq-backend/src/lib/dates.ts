/**
 * Calendar-day math in UTC. daily_summaries.date and every window boundary
 * are UTC dates, so a boundary computed in the server's local time zone lands
 * on the wrong day whenever the process is not running in UTC (a laptop, a CI
 * runner with TZ set). Build windows from these helpers instead of
 * `setDate(getDate() - n)` or `toISOString().split('T')[0]`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC calendar date of `d`, as `YYYY-MM-DD`. */
export const toUtcDateString = (d: Date): string => d.toISOString().slice(0, 10);

/** The instant exactly `n` UTC days before `now`, same time of day. */
export const utcDaysAgo = (n: number, now: Date = new Date()): Date =>
  new Date(now.getTime() - n * DAY_MS);

/** The UTC date (`YYYY-MM-DD`) `n` days before `now`. `0` is today. */
export const utcDateDaysAgo = (n: number, now: Date = new Date()): string =>
  toUtcDateString(utcDaysAgo(n, now));
