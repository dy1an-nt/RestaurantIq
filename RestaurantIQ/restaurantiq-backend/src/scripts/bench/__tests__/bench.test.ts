import { utcDaysAgo } from '../../../lib/dates';
import { resolveWindow } from '../../../lib/analyticsWindow';
import { buildDataset } from '../dataset';
import { median, percentile } from '../stats';
import { assertConfirmed, assertLoopback } from '../target';

describe('benchmark target guard', () => {
  it.each([
    'postgresql://postgres:pw@127.0.0.1:54322/postgres',
    'postgresql://postgres:pw@localhost:54322/postgres',
    'postgresql://postgres:pw@[::1]:54322/postgres',
  ])('accepts loopback: %s', (url) => {
    expect(assertLoopback('X', url)).toMatch(/:54322$/);
  });

  it.each([
    'postgresql://postgres:pw@aws-1-us-east-2.pooler.supabase.com:5432/postgres',
    'https://project.supabase.co',
    'postgresql://postgres:pw@127.0.0.1.example.com:5432/postgres',
    'postgresql://postgres:pw@localhost:54322/postgres?host=db.example.com',
    'postgresql://postgres:pw@127.0.0.1:54322/postgres?port=6543',
    ' postgresql://postgres:pw@127.0.0.1:54322/postgres',
    'not a url',
    undefined,
  ])('refuses %s', (url) => {
    expect(() => assertLoopback('X', url)).toThrow();
  });

  it('never puts the password in the error', () => {
    expect(() => assertLoopback('X', 'postgresql://u:hunter2@db.example.com/x')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('hunter2') }),
    );
  });

  it('refuses to write unless the confirmed host matches the target', () => {
    expect(() => assertConfirmed([], '127.0.0.1:54322')).toThrow();
    expect(() => assertConfirmed(['--confirm=127.0.0.1:5432'], '127.0.0.1:54322')).toThrow();
    expect(() => assertConfirmed(['--confirm=127.0.0.1:54322'], '127.0.0.1:54322')).not.toThrow();
  });
});

describe('benchmark dataset', () => {
  // Just after UTC midnight is the hard case: most of "today" is in the future.
  const anchor = new Date('2026-03-01T00:30:00.000Z');

  it('is identical for the same size and anchor', () => {
    expect(buildDataset(1000, anchor)).toEqual(buildDataset(1000, anchor));
  });

  it('keeps restaurant and order ids stable when the anchor moves', () => {
    const a = buildDataset(1000, anchor);
    const b = buildDataset(1000, new Date('2026-04-10T12:00:00.000Z'));
    expect(b.restaurantId).toBe(a.restaurantId);
    expect(b.orders.map((o) => o.id)).toEqual(a.orders.map((o) => o.id));
  });

  it('puts every order inside both endpoints\' 30-day windows', () => {
    const { orders } = buildDataset(1000, anchor);
    const dashboardFrom = resolveWindow(30, anchor).fromIso;
    const marginsFrom = utcDaysAgo(30, anchor).toISOString();
    expect(orders).toHaveLength(1000);
    for (const o of orders) {
      expect(o.ordered_at >= dashboardFrom).toBe(true);
      expect(o.ordered_at >= marginsFrom).toBe(true);
      expect(o.ordered_at <= anchor.toISOString()).toBe(true);
    }
  });

  it('uses unique ids and integer cents', () => {
    const { orders, orderItems, menuItems } = buildDataset(10_000, anchor);
    expect(new Set(orders.map((o) => o.id)).size).toBe(orders.length);
    expect(new Set(orderItems.map((i) => i.id)).size).toBe(orderItems.length);
    expect(orders.every((o) => Number.isInteger(o.total_cents))).toBe(true);
    expect(menuItems.every((m) => Number.isInteger(m.price_cents) && Number.isInteger(m.cost_cents))).toBe(true);
  });
});

describe('benchmark statistics', () => {
  it('takes the median of odd and even counts without changing the input', () => {
    const samples = [30, 10, 20];
    expect(median(samples)).toBe(20);
    expect(samples).toEqual([30, 10, 20]);
    expect(median([40, 10, 30, 20])).toBe(25);
  });

  it('reports the nearest-rank p95', () => {
    const oneTo100 = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(percentile(oneTo100, 95)).toBe(95);
    expect(percentile([5, 1, 3], 95)).toBe(5);
    expect(percentile([7], 95)).toBe(7);
  });
});
