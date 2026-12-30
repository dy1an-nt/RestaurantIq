import { utcDateDaysAgo } from '../../../lib/dates';
import { computeDemoFacts, demoConversation, demoInsights } from '../demoCopy';
import { buildDemoDay, DEMO_MENU } from '../demoDataset';

const START = Date.UTC(2027, 0, 1, 12);
const DAY_MS = 86_400_000;

describe('demo dataset', () => {
  it('builds the same orders for a date every time, so a refresh can repeat safely', () => {
    expect(buildDemoDay('2027-01-15')).toEqual(buildDemoDay('2027-01-15'));
    expect(buildDemoDay('2027-01-15')).not.toEqual(buildDemoDay('2027-01-16'));
  });

  it('keeps ids unique and every order inside its own date', () => {
    const orders = buildDemoDay('2027-01-15');
    expect(new Set(orders.map((o) => o.order.external_id)).size).toBe(orders.length);
    for (const { order, items } of orders) {
      expect(order.ordered_at.startsWith('2027-01-15T')).toBe(true);
      expect(Number.isInteger(order.total_cents)).toBe(true);
      expect(items.length).toBeGreaterThan(0);
    }
  });

  it('has a dish the trending_down alert will flag on any day', () => {
    // Two full slide cycles. alertsService fires when 5 * current < 4 * prior.
    for (let day = 0; day < 42; day++) {
      const { sliding } = computeDemoFacts(new Date(START + day * DAY_MS));
      expect(5 * sliding.currentCents).toBeLessThan(4 * sliding.priorCents);
    }
  });

  it('quotes figures in the saved answers that match the orders', () => {
    const now = new Date(START);
    const facts = computeDemoFacts(now);
    let units = 0;
    for (let age = 0; age < 30; age++) {
      for (const { items } of buildDemoDay(utcDateDaysAgo(age, now))) {
        units += items
          .filter((i) => i.menu_item_external_id === facts.thinnest.item.external_id)
          .reduce((sum, i) => sum + i.quantity, 0);
      }
    }
    expect(facts.thinnest.units).toBe(units);
    const text = JSON.stringify([demoInsights(facts), demoConversation(facts)]);
    expect(text).toContain(`${units} sold in 30 days`);
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('includes one item with no cost, to show how the app reports it', () => {
    expect(DEMO_MENU.filter((i) => i.cost_cents === null)).toHaveLength(1);
  });
});
