/** Plain-text formatting shared by every surface: pure, no imports. */

/** A count with its noun, e.g. 1 measure, 3 measures. */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
