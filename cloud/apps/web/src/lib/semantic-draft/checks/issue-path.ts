/**
 * Where a gate issue is, in words a person reads, using the names in the draft:
 * `$.datasets[0].measures[2].filters[0].right` becomes
 * `orders › revenue › filter 1 › value`. Null for the whole model (`$`).
 * Paths that don't match the draft (it changed since the check) fall back to
 * numbered items, and a part this can't read (a key that isn't a plain word,
 * a second index) is shown raw with the rest of the path, so the location is
 * never wrong and this never throws.
 */
export function describeIssuePath(contract: unknown, path: string): string | null {
  if (!path.startsWith("$")) return path;
  const parts: string[] = [];
  let node: unknown = contract;
  let words: string[] = [];
  const flush = () => {
    if (words.length) parts.push(words.join(" "));
    words = [];
  };

  const rest = path.slice(1);
  const token = new RegExp(TOKEN.source, "y");
  let read = 0;
  let match: RegExpExecArray | null;
  while (read < rest.length && (match = token.exec(rest))) {
    read = token.lastIndex;
    const [, key, index] = match;
    const child = field(node, key!);
    if (index === undefined) {
      words.push(LABELS[key!] ?? splitCamel(key!));
      node = child;
      continue;
    }
    flush();
    const position = Number(index);
    node = Array.isArray(child) ? child[position] : undefined;
    const name = field(node, "name");
    // Named items (datasets, measures, ...) read best by name; the rest by number.
    parts.push(
      NAMED.has(key!) && typeof name === "string" && name
        ? name
        : `${SINGULAR[key!] ?? splitCamel(key!)} ${position + 1}`,
    );
  }
  flush();
  // A failed sticky match resets lastIndex, so the position is tracked in `read`.
  if (read < rest.length) parts.push(rest.slice(read).replace(/^\./, ""));
  return parts.length ? parts.join(" › ") : null;
}

/** One `.key` or `.key[n]` segment, ending where the next segment starts. */
const TOKEN = /\.(\w+)(?:\[(\d+)\])?(?=$|[.[])/;

const NAMED = new Set([
  "datasets",
  "dimensions",
  "measures",
  "filters",
  "allowedFilters",
  "segments",
  "relationships",
]);
const SINGULAR: Record<string, string> = {
  datasets: "dataset",
  dimensions: "dimension",
  measures: "measure",
  filters: "filter",
  allowedFilters: "filter",
  segments: "segment",
  relationships: "relationship",
  uses: "input",
  values: "value",
};
const LABELS: Record<string, string> = { left: "field", right: "value" };

function field(node: unknown, key: string): unknown {
  return typeof node === "object" && node !== null && !Array.isArray(node)
    ? (node as Record<string, unknown>)[key]
    : undefined;
}

const splitCamel = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

const TARGET = /^\$\.datasets\[(\d+)\](?:\.measures\[(\d+)\])?/;

/**
 * The dataset, and the measure if the path names one, that a gate issue's
 * `$.datasets[i].measures[j]…` path points into. `exact` when the path stops
 * there, rather than at something inside it.
 */
export function issueTarget<
  C extends { readonly datasets: readonly { readonly measures: readonly unknown[] }[] },
>(
  contract: C,
  path: string,
): {
  readonly dataset?: C["datasets"][number];
  readonly measure?: C["datasets"][number]["measures"][number];
  readonly exact: boolean;
} {
  const match = TARGET.exec(path);
  if (!match) return { exact: false };
  const dataset = contract.datasets[Number(match[1])];
  const measure = match[2] === undefined ? undefined : dataset?.measures[Number(match[2])];
  return { dataset, measure, exact: match[0].length === path.length };
}
