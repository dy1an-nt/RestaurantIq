/**
 * Square never supplies an item cost, so a catalog sync must leave the cost the
 * owner entered alone. Drives the real normalizer and persistence layer.
 */
jest.mock('../../../db', () => {
  const { createFakeSupabase: make } = require('../../ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});
jest.mock('../../alertsService', () => ({ generateAlerts: jest.fn() }));

import { supabase } from '../../../db';
import { upsertCatalog } from '../../ingestion/persistence';
import { normalizeCatalogItem } from '../normalizers';

const db = supabase as any;
const REST = 'rest-1';

const squareRow = (variationId: string, amount: number) =>
  normalizeCatalogItem(
    {
      type: 'ITEM',
      id: `item-${variationId}`,
      itemData: {
        name: 'Burger',
        variations: [
          {
            type: 'ITEM_VARIATION',
            id: variationId,
            itemVariationData: { priceMoney: { amount: BigInt(amount), currency: 'USD' } },
          },
        ],
      },
    } as any,
    REST,
  )!;

const find = (externalId: string) =>
  db.__rows('menu_items').find((m: any) => m.external_id === externalId);

beforeEach(() => db.__reset());

describe('Square catalog sync and item cost', () => {
  it('keeps the owner cost while applying a new price and adding new items', async () => {
    await upsertCatalog([squareRow('var-1', 1200)], 'square');
    await db.from('menu_items').update({ cost_cents: 450 }).eq('id', find('var-1').id);

    await upsertCatalog([squareRow('var-1', 1400), squareRow('var-2', 900)], 'square');

    expect(find('var-1')).toMatchObject({ cost_cents: 450, price_cents: 1400 });
    expect(find('var-2')).toMatchObject({ price_cents: 900 });
  });

  it('does not claim a $0 cost for a new item', async () => {
    await upsertCatalog([squareRow('var-1', 1200)], 'square');
    expect(find('var-1').cost_cents ?? null).toBeNull();
  });
});
