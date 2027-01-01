/**
 * The demo's saved AI answers.
 *
 * No model runs for demo visitors. The wording here is fixed, and every figure
 * is computed from the same sample orders the dashboards read, so the text always
 * agrees with the charts beside it.
 */
import type { Insight } from '../anthropicService';
import type { ForecastItem } from '../forecastService';
import type { ForecastNarrative } from '../forecastNarrativeService';
import { lineCents } from '../../lib/lineCents';
import { utcDateDaysAgo } from '../../lib/dates';
import { buildDemoDay, DEMO_MENU, DemoMenuItem } from './demoDataset';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const dollars = (cents: number): string => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
const price = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
const marginPercent = (item: DemoMenuItem): number =>
  Math.round(((item.price_cents - (item.cost_cents ?? 0)) / item.price_cents) * 100);

export interface DemoFacts {
  revenueCents: number;
  top: { item: DemoMenuItem; revenueCents: number };
  /** The dish furthest down on the week before. */
  sliding: { item: DemoMenuItem; currentCents: number; priorCents: number; declinePercent: number };
  /** The dish with the lowest known margin. */
  thinnest: { item: DemoMenuItem; marginPercent: number; units: number };
  busiest: { day: string; averageCents: number };
  slowest: { day: string; averageCents: number };
}

/** Facts for the 30 UTC days ending on the date of `now`. */
export function computeDemoFacts(now: Date): DemoFacts {
  const revenue = new Map<string, number>();
  const units = new Map<string, number>();
  const current = new Map<string, number>();
  const prior = new Map<string, number>();
  const weekdayTotals = Array.from({ length: 7 }, () => ({ cents: 0, days: 0 }));
  let revenueCents = 0;
  const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n);

  for (let age = 0; age < 30; age++) {
    const date = utcDateDaysAgo(age, now);
    let dayCents = 0;
    for (const { items } of buildDemoDay(date)) {
      for (const line of items) {
        const key = line.menu_item_external_id as string;
        const cents = lineCents(line.quantity, line.unit_price_cents);
        dayCents += cents;
        add(revenue, key, cents);
        add(units, key, line.quantity);
        // The same full weeks as alertsService, which leaves today out.
        if (age >= 1 && age <= 7) add(current, key, cents);
        else if (age >= 8 && age <= 14) add(prior, key, cents);
      }
    }
    revenueCents += dayCents;
    const weekday = weekdayTotals[new Date(`${date}T00:00:00.000Z`).getUTCDay()];
    weekday.cents += dayCents;
    weekday.days += 1;
  }

  const ranked = [...DEMO_MENU].sort((a, b) => revenue.get(b.external_id)! - revenue.get(a.external_id)!);
  const slides = DEMO_MENU.map((item) => {
    const currentCents = current.get(item.external_id) ?? 0;
    const priorCents = prior.get(item.external_id) ?? 0;
    // Rounded down, matching the alert for the same dish in alertsService.
    const declinePercent = priorCents > 0 ? Math.floor(((priorCents - currentCents) / priorCents) * 100) : 0;
    return { item, currentCents, priorCents, declinePercent };
  }).sort((a, b) => b.declinePercent - a.declinePercent);
  const thinnest = DEMO_MENU.filter((i) => i.cost_cents !== null).sort((a, b) => marginPercent(a) - marginPercent(b))[0];
  const weekdays = weekdayTotals
    .map((w, i) => ({ day: WEEKDAYS[i], averageCents: Math.round(w.cents / w.days) }))
    .sort((a, b) => b.averageCents - a.averageCents);

  return {
    revenueCents,
    top: { item: ranked[0], revenueCents: revenue.get(ranked[0].external_id)! },
    sliding: slides[0],
    thinnest: { item: thinnest, marginPercent: marginPercent(thinnest), units: units.get(thinnest.external_id) ?? 0 },
    busiest: weekdays[0],
    slowest: weekdays[6],
  };
}

export function demoInsights(facts: DemoFacts): Insight[] {
  const { top, sliding, thinnest, busiest, slowest } = facts;
  // A price rise on the thinnest dish, worked through at the current volume.
  const raiseCents = 200;
  return [
    {
      menu_item_name: sliding.item.name,
      category: 'sales_anomaly',
      priority: 'high',
      title: `${sliding.item.name} is losing ground`,
      explanation: `${sliding.item.name} brought in ${dollars(sliding.currentCents)} in the last 7 full days, against ${dollars(sliding.priorCents)} the week before.`,
      metric: `Down ${sliding.declinePercent}% week over week`,
      impact: `${dollars(sliding.priorCents - sliding.currentCents)} less revenue than the week before`,
      action: 'Check for quality or availability problems first, then feature it for a week before deciding whether to cut it.',
      link: 'alerts',
    },
    {
      menu_item_name: thinnest.item.name,
      category: 'menu_performance',
      priority: 'high',
      title: `${thinnest.item.name} sells well but keeps little`,
      explanation: `It costs ${price(thinnest.item.cost_cents as number)} to make and sells for ${price(thinnest.item.price_cents)}, the lowest margin on the menu.`,
      metric: `${thinnest.marginPercent}% margin on ${thinnest.units} sold in 30 days`,
      impact: `A ${price(raiseCents)} increase would add about ${dollars(raiseCents * thinnest.units)} a month if volume holds`,
      action: `Test ${price(thinnest.item.price_cents + raiseCents)} for two weeks and watch the order count.`,
      link: 'margins',
    },
    {
      menu_item_name: top.item.name,
      category: 'menu_performance',
      priority: 'medium',
      title: `${top.item.name} leads the menu`,
      explanation: `It brought in ${dollars(top.revenueCents)} over the last 30 days, more than any other dish.`,
      metric: `${Math.round((top.revenueCents / facts.revenueCents) * 100)}% of menu revenue`,
      impact: 'Running out on a busy night would cost more than running out of anything else',
      action: `Set stock for ${top.item.name} before each ${busiest.day}.`,
      link: 'menu',
    },
    {
      menu_item_name: null,
      category: 'slow_days',
      priority: 'medium',
      title: `${slowest.day} is the quietest day`,
      explanation: `${slowest.day} averages ${dollars(slowest.averageCents)}. ${busiest.day} averages ${dollars(busiest.averageCents)}.`,
      metric: `${Math.round((slowest.averageCents / busiest.averageCents) * 100)}% of a typical ${busiest.day}`,
      impact: `Each ${slowest.day} brings in ${dollars(busiest.averageCents - slowest.averageCents)} less`,
      action: `Try one ${slowest.day} special built on a high-margin dish.`,
      link: 'analytics',
    },
  ];
}

export function demoForecastNarrative(items: ForecastItem[]): ForecastNarrative {
  const projected = items.reduce((sum, i) => sum + i.projected_revenue_next_7d_cents, 0);
  const actual = items.reduce((sum, i) => sum + i.actual_revenue_last_7d_cents, 0);
  const byChange = [...items].sort((a, b) => b.percent_change - a.percent_change);
  const up = byChange[0];
  const down = byChange[byChange.length - 1];
  const top = items[0];
  const units = (i: ForecastItem) => `${i.projected_units_next_7d} units projected, against ${i.actual_units_last_7d} last week`;

  return {
    summary:
      `The next 7 days project to ${dollars(projected)} in sales. The last 7 came to ${dollars(actual)}.\n\n` +
      `${top.name} should bring in the most, at ${dollars(top.projected_revenue_next_7d_cents)}. ` +
      `${up.name} has the strongest outlook against last week and ${down.name} the weakest, so adjust those two orders first.`,
    callouts: [
      { title: `Cover ${top.name} first`, detail: `${units(top)}. It is the largest line in the forecast.` },
      { title: `Review the ${up.name} order`, detail: `${units(up)}.` },
      { title: `Hold back on ${down.name}`, detail: `${units(down)}. Order to the projection to avoid waste.` },
    ],
  };
}

export interface DemoConversation {
  title: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
}

export function demoConversation(facts: DemoFacts): DemoConversation {
  const { top, sliding, thinnest } = facts;
  return {
    title: 'What should I change this week?',
    messages: [
      { role: 'user', content: 'What should I change on the menu this week?' },
      {
        role: 'assistant',
        content:
          `Start with ${sliding.item.name}. It brought in ${dollars(sliding.currentCents)} in the last 7 full days, down ${sliding.declinePercent}% from ${dollars(sliding.priorCents)} the week before.\n\n` +
          `Then look at the price of ${thinnest.item.name}. At ${price(thinnest.item.price_cents)} it keeps ${thinnest.marginPercent}% after food cost, the lowest margin on the menu.`,
      },
      { role: 'user', content: 'Which dish should I promote?' },
      {
        role: 'assistant',
        content:
          `${top.item.name}. It is already the top seller at ${dollars(top.revenueCents)} over 30 days, and it keeps ${marginPercent(top.item)}% after food cost, so extra orders are worth having.`,
      },
    ],
  };
}
