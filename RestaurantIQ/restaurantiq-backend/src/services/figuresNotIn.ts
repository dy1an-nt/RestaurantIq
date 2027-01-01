const FIGURE = /\$([\d,]+(?:\.\d+)?)(?:\s?(k|thousand|m|million)\b)?|(\d+(?:\.\d+)?)%/gi;

const figuresIn = (text: string) =>
  Array.from(text.matchAll(FIGURE), ([written, dollars, scale, percent]) => ({
    written,
    percent: percent !== undefined,
    value:
      parseFloat((percent ?? dollars).replace(/,/g, '')) *
      (!scale ? 1 : scale.toLowerCase().startsWith('m') ? 1_000_000 : 1_000),
  }));

/**
 * The dollar amounts and percentages in `text` that are nowhere in `given`, the
 * data Claude was sent. Prompts forbid working figures out or making them up, but
 * the model still does both at times, and gets them wrong. Whole numbers pass, so
 * "$1,391" may stand for $1,391.61. It cannot tell a real figure quoted for the
 * wrong thing.
 */
export function figuresNotIn(text: string, given: string): string[] {
  const known = figuresIn(given);
  return figuresIn(text)
    .filter((f) => !known.some((k) => k.percent === f.percent && Math.abs(k.value - f.value) < 1))
    .map((f) => f.written);
}
