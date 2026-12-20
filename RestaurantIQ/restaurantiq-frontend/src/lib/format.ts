/**
 * The one place money becomes a display string. Every monetary value in this
 * app is integer cents until it is shown, so components import these instead
 * of dividing by 100 themselves; a local copy drifts (thousands separators,
 * rounding) and the same amount then reads differently on two pages.
 *
 * `formatCents` is the default for any exact amount, `formatDollars` for
 * headline figures where cents are noise, and `formatCompactDollars` for chart
 * axes and tight summaries.
 */

/** `123456` → `"$1,234.56"`. Exact amount, thousands-separated, always 2dp. */
export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

/** `123456` → `"$1,235"`. Rounded to whole dollars for headline/KPI display. */
export function formatDollars(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

/**
 * `123456` → `"$1.2k"`, `95000` → `"$950"`, `-250000` → `"-$2.5k"`. Whole dollars
 * below $1,000, one decimal of thousands above it.
 */
export function formatCompactDollars(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.round(abs / 100);
  const sign = cents < 0 && dollars > 0 ? '-' : '';
  if (dollars >= 1000) {
    // Round once, from cents, to tenths of a thousand.
    return `${sign}$${(Math.round(abs / 10000) / 10).toLocaleString('en-US')}k`;
  }
  return `${sign}$${dollars}`;
}

/**
 * Human-readable "x ago" for an ISO timestamp (or `null`). Centralized here
 * because the same helper had been copy-pasted into several pages. Used by the
 * "Last synced" indicators so every data surface phrases freshness identically.
 */
export function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'never';
  const diffMs = Date.now() - then;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
