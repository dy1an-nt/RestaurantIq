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
});
