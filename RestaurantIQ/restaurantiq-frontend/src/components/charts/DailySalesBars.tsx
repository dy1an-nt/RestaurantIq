import { formatCents } from '../../lib/format';

export interface DailySalesPoint {
  date: string;
  revenue_cents: number;
}

interface Props {
  data: DailySalesPoint[];
  /** First and last day to draw (YYYY-MM-DD). Days with no sales show as gaps. */
  from: string;
  to: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// Dates are calendar days, so read and format them in UTC to avoid a day shift.
const toUtc = (date: string) => new Date(`${date}T00:00:00.000Z`);
const formatDay = (d: Date, withWeekday = false) =>
  d.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(withWeekday ? { weekday: 'short' } : {}),
  });

/**
 * Daily sales as plain bars, with Fridays and Saturdays in the accent color so
 * the weekly rhythm reads at a glance. The API leaves out days with no sales;
 * they are filled in here so the bars keep an even time scale.
 */
const DailySalesBars = ({ data, from, to }: Props) => {
  const byDate = new Map(data.map((p) => [p.date, p.revenue_cents]));
  const days: { day: Date; cents: number }[] = [];
  for (let t = toUtc(from).getTime(); t <= toUtc(to).getTime(); t += DAY_MS) {
    const day = new Date(t);
    days.push({ day, cents: byDate.get(day.toISOString().slice(0, 10)) ?? 0 });
  }
  const max = Math.max(...days.map((d) => d.cents), 1);

  return (
    <figure className="m-0">
      <div
        role="img"
        aria-label={`Daily sales from ${formatDay(toUtc(from))} to ${formatDay(toUtc(to))}, highest day ${formatCents(max)}`}
        className="flex items-end gap-1 sm:gap-1.5 h-[220px]"
      >
        {days.map(({ day, cents }) => {
          const isWeekend = day.getUTCDay() === 5 || day.getUTCDay() === 6;
          return (
            <div
              key={day.getTime()}
              title={`${formatDay(day, true)}: ${formatCents(cents)}`}
              className="group flex-1 h-full flex items-end"
            >
              <div
                className={`w-full rounded-t-[5px] transition-opacity group-hover:opacity-75 ${isWeekend ? 'bg-accent' : 'bg-navy-200/70'}`}
                style={{ height: `${(100 * cents) / max}%` }}
              />
            </div>
          );
        })}
      </div>
      <figcaption className="mt-3 flex justify-between text-[12px] text-ink-3">
        <span>{formatDay(toUtc(from))}</span>
        <span>{formatDay(toUtc(to))}</span>
      </figcaption>
    </figure>
  );
};

export default DailySalesBars;
