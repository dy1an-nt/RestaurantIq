/** The forecast sent to Claude has to fit its context window whatever the menu size. */
const create = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn(() => ({ messages: { create } })),
  APIError: class extends Error {},
}));
jest.mock('../../db', () => ({ supabase: {} }));

import { generateForecastNarrative } from '../forecastNarrativeService';
import type { ForecastItem } from '../forecastService';

const item = (i: number): ForecastItem => ({
  menu_item_id: `item-${i}`,
  name: `Item ${i}`,
  category: 'Mains',
  projected_units_next_7d: 1,
  projected_revenue_next_7d_cents: i,
  actual_units_last_7d: 1,
  actual_revenue_last_7d_cents: i,
  trend_direction: 'flat',
  percent_change: 0,
  confidence: 'high',
});

const sentItems = async (count: number): Promise<string[]> => {
  create.mockResolvedValueOnce({
    content: [{ type: 'tool_use', input: { summary: 's', callouts: [] } }],
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  await generateForecastNarrative(Array.from({ length: count }, (_, i) => item(i)));
  return JSON.parse(create.mock.lastCall[0].messages[0].content).items.map((i: { name: string }) => i.name);
};

it('sends every item in its given order when they fit', async () => {
  expect(await sentItems(300)).toEqual(Array.from({ length: 300 }, (_, i) => `Item ${i}`));
});

it('sends the 300 items with the most projected revenue from a larger menu', async () => {
  const names = await sentItems(1200);
  expect(names).toHaveLength(300);
  expect(names).toContain('Item 1199');
  expect(names).not.toContain('Item 899');
});
