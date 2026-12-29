import { lineCents } from '../lineCents';

/** Exact answer in integers: quantity in 1/100000ths, half a cent rounds up. */
const exact = (quantity1e5: number, cents: number): number =>
  Number((BigInt(quantity1e5) * BigInt(cents) * 2n + 100000n) / 200000n);

describe('lineCents', () => {
  it.each([
    [2, 1295, 2590],
    [0.375, 999, 375],
    [1.005, 100, 101], // 1.005 * 100 is 100.49999999999999
    [0.009, 1500, 14], // 0.009 * 1500 is 13.499999999999998
    [0.5, -5, -3], // away from zero, like Postgres
    [0, 1295, 0],
  ])('%p at %p cents is %p cents', (quantity, cents, expected) => {
    expect(lineCents(quantity, cents)).toBe(expected);
  });

  it('matches exact decimal rounding across quantities and prices', () => {
    let mismatches = 0;
    for (let thousandths = 1; thousandths <= 3000; thousandths += 7) {
      for (let cents = 1; cents <= 2000; cents++) {
        if (lineCents(thousandths / 1000, cents) !== exact(thousandths * 100, cents)) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });
});
