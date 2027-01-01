/** Integer cents as dollars for text, e.g. `$1,234.50` or `-$3.00`. */
export const formatCents = (cents: number): string =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
