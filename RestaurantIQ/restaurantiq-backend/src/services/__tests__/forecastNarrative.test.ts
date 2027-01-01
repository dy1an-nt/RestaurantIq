/**
 * The figures the forecast summary is written from. Claude once added the items
 * up to $641 when they came to $6,951.
 */
const createMock = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  ...jest.requireActual('@anthropic-ai/sdk'),
  __esModule: true,
  default: class {
    messages = { create: (...args: unknown[]) => createMock(...args) };
  },
}));
jest.mock('../../db', () => ({ supabase: {} }));

import { generateForecastNarrative } from '../forecastNarrativeService';
import type { ForecastItem } from '../forecastService';

const item = (n: number): ForecastItem => ({
  menu_item_id: `m${n}`,
  name: `Item ${n}`,
  category: 'Mains',
  projected_units_next_7d: 10,
  projected_revenue_next_7d_cents: 100_050,
  actual_units_last_7d: 12,
  actual_revenue_last_7d_cents: 120_000,
  trend_direction: 'down',
  percent_change: -16.7,
  confidence: 'high',
});

it('sends finished totals in dollars, covering items too numerous to list', async () => {
  createMock.mockResolvedValue({ content: [{ type: 'tool_use', input: {} }], usage: {} });
  await generateForecastNarrative(Array.from({ length: 301 }, (_, n) => item(n)));

  const message: string = createMock.mock.lastCall[0].messages[0].content;
  const sent = JSON.parse(message);
  expect(message).not.toContain('cents');
  expect(sent.total).toEqual({
    projected_revenue_next_7d: '$301,150.50',
    actual_revenue_last_7d: '$361,200.00',
    revenue_change: '-$60,049.50',
  });
  expect(sent.items).toHaveLength(300);
  expect(sent.items[0]).toMatchObject({ projected_revenue_next_7d: '$1,000.50', revenue_change: '-$199.50' });
});
