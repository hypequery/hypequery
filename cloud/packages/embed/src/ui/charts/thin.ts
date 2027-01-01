/**
 * Fewer points for a chart given more than can be drawn. The server keeps a
 * time chart within its type's budget by stepping the grain up, but a running
 * total or a chat answer can hold a row a day for decades, and a mark for each
 * freezes the page.
 *
 * Points are dropped, never summed: a distinct count or a running total has no
 * sum. Each run of points keeps the ones where any of `read` is highest or
 * lowest, and a gap if it has one, so no peak, dip or break goes missing. Every
 * run keeps as many as the next, so time still reads evenly along the axis.
 */
export function thinPoints<P>(
  points: readonly P[],
  limit: number,
  read: readonly ((point: P) => number | null)[],
): readonly P[] {
  if (points.length <= limit || !read.length) return points;
  // The ends stay: where the range starts, and the last two, which a running period's tail joins.
  const first = points.slice(0, 1);
  const last = points.slice(-2);
  const middle = points.slice(1, -2);
  const room = Math.max(1, limit - first.length - last.length);
  const each = Math.min(room, read.length * 2 + 1);
  const runs = Math.floor(room / each);
  const kept: P[] = [];
  for (let run = 0; run < runs; run++) {
    const from = Math.floor((run * middle.length) / runs);
    const to = Math.floor(((run + 1) * middle.length) / runs);
    kept.push(...telling(middle.slice(from, to), each, read));
  }
  return [...first, ...kept, ...last];
}

/** A run's `count` most telling points, in order: highs, lows and a gap, then its earliest. */
function telling<P>(
  run: readonly P[],
  count: number,
  read: readonly ((point: P) => number | null)[],
): P[] {
  const picked = new Set<number>();
  const gap = run.findIndex((point) => read.every((value) => value(point) === null));
  if (gap >= 0) picked.add(gap);
  for (const value of read) {
    let high = -1;
    let low = -1;
    run.forEach((point, index) => {
      const at = value(point);
      if (at === null) return;
      if (high < 0 || at > value(run[high]!)!) high = index;
      if (low < 0 || at < value(run[low]!)!) low = index;
    });
    if (high >= 0) picked.add(high).add(low);
  }
  for (let index = 0; picked.size < count && index < run.length; index++) picked.add(index);
  return [...picked]
    .slice(0, count)
    .sort((a, b) => a - b)
    .map((index) => run[index]!);
}
