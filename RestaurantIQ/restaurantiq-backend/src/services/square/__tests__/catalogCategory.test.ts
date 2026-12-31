/**
 * Square lists only a category id on each item. The names come back in the same
 * response, under relatedObjects. The payloads are typed with Square's own
 * CatalogObject so they cannot carry a name where Square never sends one.
 */
jest.mock('../../../db', () => {
  const { createFakeSupabase: make } = require('../../ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});
jest.mock('../../alertsService', () => ({ generateAlerts: jest.fn() }));
jest.mock('../../ingestion/ensureFreshToken', () => ({ ensureFreshToken: async () => 'token' }));
const searchCatalogObjects = jest.fn();
jest.mock('../squareClient', () => ({
  isMockMode: () => false,
  getSquareClient: () => ({
    catalogApi: { searchCatalogObjects },
    ordersApi: { searchOrders: async () => ({ result: { orders: [] } }) },
  }),
}));

import type { CatalogItem, CatalogObject } from 'square';
import { supabase } from '../../../db';
import { ingestSquare } from '../ingestSquare';

const db = supabase as any;

const item = (id: string, fields: Partial<CatalogItem>): CatalogObject => ({
  type: 'ITEM',
  id,
  itemData: {
    name: id,
    variations: [
      {
        type: 'ITEM_VARIATION',
        id: `${id}-var`,
        itemVariationData: { priceMoney: { amount: BigInt(1000), currency: 'USD' } },
      },
    ],
    ...fields,
  },
});
const category = (id: string, name: string): CatalogObject => ({
  type: 'CATEGORY',
  id,
  categoryData: { name },
});

const syncedCategories = async (): Promise<Record<string, string>> => {
  await ingestSquare('rest-1');
  return Object.fromEntries(db.__rows('menu_items').map((m: any) => [m.name, m.category]));
};

beforeEach(() => {
  db.__reset();
  db.__seed('restaurants', [{ id: 'rest-1', square_location_id: 'loc-1', square_access_token: 'x' }]);
  searchCatalogObjects.mockReset();
});

it('saves the category name, on every page', async () => {
  searchCatalogObjects
    .mockResolvedValueOnce({
      result: {
        cursor: 'page-2',
        objects: [item('Burger', { categories: [{ id: 'cat-mains' }] })],
        relatedObjects: [category('cat-mains', 'Mains')],
      },
    })
    .mockResolvedValueOnce({
      result: {
        objects: [item('Lemonade', { categories: [{ id: 'cat-drinks' }] })],
        relatedObjects: [category('cat-drinks', 'Drinks')],
      },
    });
  expect(await syncedCategories()).toEqual({ Burger: 'Mains', Lemonade: 'Drinks' });
});

it('prefers the reporting category, and reads the older single id', async () => {
  searchCatalogObjects.mockResolvedValueOnce({
    result: {
      objects: [
        item('Burger', { reportingCategory: { id: 'cat-mains' }, categories: [{ id: 'cat-lunch' }] }),
        item('Lemonade', { categoryId: 'cat-drinks' }),
      ],
      relatedObjects: [
        category('cat-lunch', 'Lunch'),
        category('cat-mains', 'Mains'),
        category('cat-drinks', 'Drinks'),
      ],
    },
  });
  expect(await syncedCategories()).toEqual({ Burger: 'Mains', Lemonade: 'Drinks' });
});

it('uses the next category when one has no name, then Uncategorized', async () => {
  searchCatalogObjects.mockResolvedValueOnce({
    result: {
      objects: [
        item('Burger', { reportingCategory: { id: 'cat-gone' }, categories: [{ id: 'cat-mains' }] }),
        item('Mystery', {}),
      ],
      relatedObjects: [category('cat-mains', 'Mains')],
    },
  });
  expect(await syncedCategories()).toEqual({ Burger: 'Mains', Mystery: 'Uncategorized' });
});
