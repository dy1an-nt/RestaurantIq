/**
 * Whole cents for `quantity` units at `unitCents` each.
 *
 * Quantities can be fractional (sold by weight), and the same line is also
 * priced in SQL as `round(quantity * unit_price_cents)`, which is exact. Plain
 * `Math.round(quantity * unitCents)` is not: 1.005 * 100 is 100.49999999999999,
 * a cent short. Counting the quantity in 1/100000ths, the precision the column
 * stores, keeps the multiplication in whole numbers. Halves round away from
 * zero, as Postgres does.
 */
const QUANTITY_SCALE = 1e5;

export const lineCents = (quantity: number, unitCents: number): number => {
  const scaled = Math.round(quantity * QUANTITY_SCALE) * unitCents;
  const cents = Math.round(Math.abs(scaled) / QUANTITY_SCALE);
  return scaled < 0 ? -cents : cents;
};
