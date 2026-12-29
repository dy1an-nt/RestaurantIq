jest.mock('../../db', () => ({ supabase: {} }));

import { buildForecast } from '../forecastService';
import { utcDateDaysAgo } from '../../lib/dates';

describe('buildForecast', () => {
  it('reports weekly units without floating-point noise for an item sold by weight', () => {
    const summaries = Array.from({ length: 20 }, (_, i) => ({
      menu_item_id: 'm1',
      date: utcDateDaysAgo(i),
      total_quantity: i === 0 ? 0.1 : i === 1 ? 0.2 : i < 7 ? 0 : 1,
      total_revenue_cents: 100,
    }));

    const { items } = buildForecast({
      menuItems: [{ id: 'm1', name: 'Salad', category: 'Mains' }],
      summaries,
    });

    expect(items[0].actual_units_last_7d).toBe(0.3); // 0.1 + 0.2 is 0.30000000000000004
  });
});
