jest.mock('../../db', () => ({ supabase: {} }));

import { buildMarginAnalysis } from '../marginAnalysisService';

describe('buildMarginAnalysis', () => {
  it('keeps 30-day profit in whole cents for an item sold by weight', () => {
    const { summary, negativeMarginItems } = buildMarginAnalysis(
      [{ id: 'm1', name: 'Salad', category: 'Mains', price_cents: 300, cost_cents: 999 }],
      [{ menu_item_id: 'm1', total_orders: 1, total_quantity: 0.375, total_revenue_cents: 113 }],
    );
    expect(negativeMarginItems[0].profit_30d_cents).toBe(-262); // -699 x 0.375 = -262.125
    expect(Number.isInteger(summary.totalProfitCents)).toBe(true);
  });

  it('ranks top profit across the whole menu, not only the items in a group', () => {
    const item = (id: string, price_cents: number, cost_cents: number | null) => ({
      id, name: id, category: null, price_cents, cost_cents,
    });
    const sold = (menu_item_id: string, total_orders: number, price_cents: number) => ({
      menu_item_id, total_orders, total_quantity: total_orders, total_revenue_cents: total_orders * price_cents,
    });
    const result = buildMarginAnalysis(
      [
        item('fries', 1000, 200),
        item('salmon', 3000, 1000),
        item('burger', 1500, 700),
        item('soup', 800, 300),
        item('steak', 4000, 2600),
        item('loss', 500, 900),
        item('no-cost', 9000, null),
        item('unsold', 2000, 100),
      ],
      [
        sold('fries', 90, 1000),
        sold('salmon', 60, 3000),
        sold('burger', 50, 1500),
        sold('soup', 20, 800),
        sold('steak', 40, 4000),
        sold('loss', 30, 500),
        sold('no-cost', 99, 9000),
      ],
    );
    const grouped = [
      ...result.negativeMarginItems,
      ...result.repricingCandidates,
      ...result.lowVelocityPremiumItems,
      ...result.healthyPerformers,
    ].map((i) => i.id);
    expect(grouped).not.toContain('salmon');
    expect(result.topProfitItems.map((i) => [i.id, i.profit_30d_cents])).toEqual([
      ['salmon', 120_000],
      ['fries', 72_000],
      ['steak', 56_000],
      ['burger', 40_000],
      ['soup', 10_000],
    ]);
  });
});
