/**
 * The figures Claude quotes. Each one is checked against a total worked out by
 * hand, because nobody checks them after they are in an answer.
 */
import { buildSalesFigures, SalesRow, totalRanges } from '../salesFigures';

/** Friday, in the middle of the day. */
const NOW = new Date('2027-01-01T12:00:00Z');
const dateOf = (ago: number) => new Date(NOW.getTime() - ago * 86_400_000).toISOString().slice(0, 10);

const sales = (id: string, days: number[], cents: (ago: number) => number, units = 1): SalesRow[] =>
  days.map((ago) => ({
    menu_item_id: id,
    date: dateOf(ago),
    total_quantity: units,
    total_revenue_cents: cents(ago),
    menu_items: { name: id, category: 'Mains' },
  }));
const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const orders = (from: number, to: number, count: number) => new Map(days(from, to).map((ago) => [dateOf(ago), count]));

it('totals and compares full periods, in dollars', () => {
  // $100 a day, then $120 a day for the last week. Today's $999 must not count.
  const rows = sales('Burger', days(0, 30), (ago) => (ago === 0 ? 99_900 : ago <= 7 ? 12_000 : 10_000), 2);
  const figures = buildSalesFigures(rows, orders(0, 30, 5), NOW);

  expect(figures.dates).toEqual({
    last_7_days: '2026-12-25 to 2026-12-31',
    previous_7_days: '2026-12-18 to 2026-12-24',
    last_14_days: '2026-12-18 to 2026-12-31',
    previous_14_days: '2026-12-04 to 2026-12-17',
    last_30_days: '2026-12-02 to 2026-12-31',
  });
  expect(figures.restaurant).toEqual({
    last_7_days: { revenue: '$840.00', orders: 35, average_order: '$24.00' },
    previous_7_days: { revenue: '$700.00', orders: 35, average_order: '$20.00' },
    change_7_days: '+$140.00 (+20%)',
    last_14_days: { revenue: '$1,540.00', orders: 70, average_order: '$22.00' },
    previous_14_days: { revenue: '$1,400.00', orders: 70, average_order: '$20.00' },
    change_14_days: '+$140.00 (+10%)',
    last_30_days: { revenue: '$3,140.00', orders: 150, average_order: '$20.93' },
  });
  expect(figures.items).toEqual([
    expect.objectContaining({
      name: 'Burger',
      category: 'Mains',
      average_price: '$52.33',
      last_7_days: { revenue: '$840.00', units: 14 },
      change_7_days: '+$140.00 (+20%)',
    }),
  ]);
});

it('describes a drop, and gives no percentage when there were no earlier sales', () => {
  const rows = [
    ...sales('Old', days(1, 30), (ago) => (ago <= 7 ? 5_000 : 10_000)),
    ...sales('Seasonal', [20, 3, 2, 1], () => 1_000),
  ];
  const { items } = buildSalesFigures(rows, new Map(), NOW);
  expect(items.map((i) => [i.name, i.change_7_days])).toEqual([
    ['Old', '-$350.00 (-50%)'],
    ['Seasonal', '+$30.00'],
  ]);
});

it('compares nothing until sales cover both periods', () => {
  const comparisons = (history: number) => {
    const { restaurant } = buildSalesFigures(sales('Burger', days(1, history), () => 1_000), new Map(), NOW);
    return [restaurant.change_7_days, restaurant.change_14_days];
  };
  expect(comparisons(13)).toEqual([undefined, undefined]);
  expect(comparisons(14)).toEqual(['$0.00 (0%)', undefined]);
  expect(comparisons(27)).toEqual(['$0.00 (0%)', undefined]);
  expect(comparisons(28)).toEqual(['$0.00 (0%)', '$0.00 (0%)']);
});

it('averages each weekday, counting days with no sales', () => {
  // Saturdays were 6, 13, 20 and 27 days ago. Two of them had sales.
  const rows = [...sales('Burger', [6, 13], () => 10_000), ...sales('Burger', [28], () => 4_000)];
  const { average_by_weekday } = buildSalesFigures(rows, new Map([[dateOf(6), 9], [dateOf(28), 2]]), NOW);
  expect(average_by_weekday).toHaveLength(7);
  expect(average_by_weekday).toContainEqual({ weekday: 'Saturday', revenue: '$50.00', orders: 2.3 });
  expect(average_by_weekday).toContainEqual({ weekday: 'Friday', revenue: '$10.00', orders: 0.5 });
  expect(average_by_weekday).toContainEqual({ weekday: 'Monday', revenue: '$0.00', orders: 0 });
});

it('keeps sales of a deleted item in the restaurant total only', () => {
  const deleted = sales('Gone', [1], () => 500).map((r) => ({ ...r, menu_item_id: null, menu_items: null }));
  const figures = buildSalesFigures([...sales('Burger', [1], () => 1_000), ...deleted], new Map(), NOW);
  expect(figures.restaurant.last_7_days.revenue).toBe('$15.00');
  expect(figures.items.map((i) => i.name)).toEqual(['Burger']);
});

it('removes floating-point noise from items sold by weight', () => {
  const rows = [...sales('Ham', [1], () => 100, 0.1), ...sales('Ham', [2], () => 200, 0.2)];
  expect(buildSalesFigures(rows, new Map(), NOW).items[0].last_7_days.units).toBe(0.3);
});

it('lists each day once, oldest first, against an average day of that weekday', () => {
  // Fridays were 7 and 14 days ago: $60 and $20, so $40 on average.
  const rows = [
    ...sales('A', [14, 7, 0], (ago) => (ago === 14 ? 2_000 : 1_050)),
    ...sales('B', [7], () => 4_950),
  ];
  const { daily_totals } = buildSalesFigures(rows, new Map([[dateOf(7), 4]]), NOW);
  expect(daily_totals).toEqual([
    { date: '2026-12-18', weekday: 'Friday', revenue: '$20.00', orders: 0, change_from_weekday_average: '-$20.00 (-50%)' },
    { date: '2026-12-25', weekday: 'Friday', revenue: '$60.00', orders: 4, change_from_weekday_average: '+$20.00 (+50%)' },
    { date: '2027-01-01', weekday: 'Friday', revenue: '$10.50', orders: 0, unfinished: true },
  ]);
});

it('totals any dates, including the first and last day', () => {
  // Claude once added the second range up to $3,325.00.
  const cents: Record<number, number> = { 9: 100, 8: 89_305, 7: 134_210, 6: 139_280, 5: 100 };
  const rows = sales('Burger', [9, 8, 7, 6, 5], (ago) => cents[ago]);
  rows.push(...sales('Burger', [11], () => 0));
  const range = (from: number, to: number) => ({ from: dateOf(from), to: dateOf(to) });
  expect(totalRanges(rows, orders(5, 9, 10), [range(6, 5), range(8, 6), range(11, 9)], undefined, NOW)).toEqual([
    { from: '2026-12-21 (Monday)', to: '2026-12-23 (Wednesday)', revenue: '$1.00', orders: 10, average_order: '$0.10', days_with_sales: 2 },
    {
      from: '2026-12-24 (Thursday)',
      to: '2026-12-26 (Saturday)',
      revenue: '$3,627.95',
      orders: 30,
      average_order: '$120.93',
      days_with_sales: 3,
      change_from_range_before: '+$3,626.95 (+362695%)',
    },
    // Two days against three is not a fair comparison.
    { from: '2026-12-26 (Saturday)', to: '2026-12-27 (Sunday)', revenue: '$1,393.80', orders: 20, average_order: '$69.69', days_with_sales: 2 },
  ]);
});

it('totals one item, and says when there is no such item', () => {
  // Asked about one item, Claude once made up its sales for each day.
  const rows = [...sales('Truffle Fries', [2, 1], () => 1_200, 2), ...sales('Burger', [2, 1], () => 9_900)];
  const ranges = [{ from: dateOf(2), to: dateOf(1) }];
  expect(totalRanges(rows, orders(1, 2, 9), ranges, 'truffle fries', NOW)).toEqual([
    { from: '2026-12-30 (Wednesday)', to: '2026-12-31 (Thursday)', revenue: '$24.00', units: 4, days_with_sales: 2 },
  ]);
  expect(totalRanges(rows, orders(1, 2, 9), ranges, 'Lasagna', NOW)).toEqual({
    error: 'No sales found for an item named "Lasagna".',
  });
});

describe('totals for dates the model chose', () => {
  const rows = sales('Burger', days(0, 20), () => 10_000);
  const ask = (...ranges: Array<[string, string]>) =>
    totalRanges(rows, new Map(), ranges.map(([from, to]) => ({ from, to })), undefined, NOW);

  it('never reports dates without data as $0', () => {
    const note = 'The data only covers 2026-12-12 to 2027-01-01.';
    expect(ask(['2026-11-01', '2026-11-30'])).toEqual([{ from: '2026-11-01', to: '2026-11-30', note }]);
    // Three days of data against seven: counted for the days it covers, and not compared.
    const [partial, full] = ask(['2026-12-08', '2026-12-14'], ['2026-12-15', '2026-12-21']) as any[];
    expect(partial).toMatchObject({ from: '2026-12-12 (Saturday)', revenue: '$300.00', note });
    expect(full.revenue).toBe('$700.00');
    expect(full).not.toHaveProperty('change_from_range_before');
  });

  it('marks a range that includes today as unfinished, and does not compare it', () => {
    const [, latest] = ask(['2026-12-19', '2026-12-25'], ['2026-12-26', '2027-01-01']) as any[];
    expect(latest).toMatchObject({ revenue: '$700.00', unfinished: true });
    expect(latest).not.toHaveProperty('change_from_range_before');
  });

  it.each([
    ['2026-12-1', '2026-12-9'],
    ['2026-12-24T00:00:00Z', '2026-12-26'],
    ['yesterday', 'yesterday'],
    ['2026-13-45', '2026-13-46'],
    ['2026-02-30', '2026-12-20'],
    ['2026-12-26', '2026-12-24'],
  ])('refuses %s to %s', (from, to) => {
    expect(ask([from, to])).toEqual({ error: expect.stringContaining('YYYY-MM-DD') });
  });
});

it('does not read a new item as growth', () => {
  const rows = [...sales('Burger', days(1, 30), () => 1_000), ...sales('New', days(1, 10), () => 1_000)];
  const { items } = buildSalesFigures(rows, new Map(), NOW);
  expect(items.map((i) => [i.name, i.change_7_days])).toEqual([['Burger', '$0.00 (0%)'], ['New', undefined]]);
});

it('counts items with the same name as one, as a question about them does', () => {
  const rows = [...sales('Burger', [1], () => 7_000), ...sales('Burger', [1], () => 5_000)];
  rows[1].menu_item_id = 'the-one-from-doordash';
  const { items } = buildSalesFigures(rows, new Map(), NOW);
  expect(items.map((i) => [i.name, i.last_7_days.revenue])).toEqual([['Burger', '$120.00']]);
});

it('compares a day with its weekday average only after two weeks', () => {
  const dayOf = (history: number) =>
    buildSalesFigures(sales('Burger', days(1, history), () => 1_000), new Map(), NOW).daily_totals[0];
  expect(dayOf(13)).not.toHaveProperty('change_from_weekday_average');
  expect(dayOf(14)).toHaveProperty('change_from_weekday_average', '$0.00 (0%)');
});
