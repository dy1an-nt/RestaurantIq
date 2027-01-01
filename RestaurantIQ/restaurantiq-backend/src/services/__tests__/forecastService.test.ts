jest.mock('../../db', () => ({ supabase: {} }));

import { buildForecast } from '../forecastService';
import { utcDateDaysAgo } from '../../lib/dates';

/** Forecasts one item that sells `unitsOn(daysAgo)` a day at $1 each. Zero means no row, as in the database. */
const forecast = (unitsOn: (daysAgo: number) => number) =>
  buildForecast({
    menuItems: [{ id: 'm1', name: 'Salad', category: 'Mains' }],
    summaries: Array.from({ length: 40 }, (_, ago) => ago)
      .filter((ago) => unitsOn(ago) > 0)
      .map((ago) => ({
        menu_item_id: 'm1',
        date: utcDateDaysAgo(ago),
        total_quantity: unitsOn(ago),
        total_revenue_cents: Math.round(unitsOn(ago) * 100),
      })),
  });

describe('buildForecast', () => {
  it('reports weekly units without floating-point noise for an item sold by weight', () => {
    const { items } = forecast((ago) => (ago === 1 ? 0.1 : ago === 2 ? 0.2 : ago >= 8 && ago <= 21 ? 1 : 0));
    expect(items[0].actual_units_last_7d).toBe(0.3); // 0.1 + 0.2 is 0.30000000000000004
  });

  it('projects steady sales as flat when today has no sales yet', () => {
    const { items } = forecast((ago) => (ago === 0 ? 0 : 10));
    expect(items[0]).toMatchObject({
      actual_units_last_7d: 70,
      actual_revenue_last_7d_cents: 7000,
      projected_units_next_7d: 70,
      projected_revenue_next_7d_cents: 7000,
      percent_change: 0,
      trend_direction: 'flat',
      confidence: 'high',
    });
  });

  it('gives the same forecast at the start and the end of a day', () => {
    expect(forecast((ago) => (ago === 0 ? 25 : 10))).toEqual(forecast((ago) => (ago === 0 ? 0 : 10)));
  });

  it('counts days 1 to 7 as the last 7 days', () => {
    const soldExtraOn = (day: number) => forecast((ago) => (ago === day ? 15 : 10)).items[0].actual_units_last_7d;
    expect([0, 1, 7, 8].map(soldExtraOn)).toEqual([70, 75, 75, 70]);
  });

  it('reads history from days 1 to 28', () => {
    // 13 days of sales is one short of the minimum, so the extra day decides it.
    const hasEnoughWith = (day: number) =>
      forecast((ago) => ((ago >= 2 && ago <= 14) || ago === day ? 10 : 0)).items.length === 1;
    expect([0, 1, 28, 29].map(hasEnoughWith)).toEqual([false, true, true, false]);
  });
});
