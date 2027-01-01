import { buildSalesFigures, SalesRow } from './salesFigures';

/** Most items sent to the model, so the prompt fits its context on any menu size. */
export const MAX_PROMPT_ITEMS = 300;

/** The sales data for the insights prompt. Every total is already worked out. */
export function buildInsightsMessage(rows: SalesRow[], orderCounts: Map<string, number>): string {
  const figures = buildSalesFigures(rows, orderCounts);
  const items = figures.items.slice(0, MAX_PROMPT_ITEMS);
  const note =
    items.length < figures.items.length
      ? `items covers only the ${items.length} of ${figures.items.length} items with the most revenue. ` +
        'Do not call an item missing from it unsold.\n\n'
      : '';
  return note + JSON.stringify({ ...figures, items });
}
