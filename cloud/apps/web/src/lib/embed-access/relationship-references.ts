import type { AnyDataset } from "@/lib/contracts";

/** Every qualified (`relationship.field`) name a query body references. */
function qualifiedNames(body: unknown): string[] {
  if (typeof body !== "object" || body === null) return [];
  const source = body as Record<string, unknown>;
  const names: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.includes(".")) names.push(value);
  };
  for (const key of ["dimensions", "measures"] as const) {
    if (Array.isArray(source[key])) source[key].forEach(add);
  }
  if (Array.isArray(source.orderBy)) {
    for (const entry of source.orderBy) add((entry as { field?: unknown } | null)?.field);
  }
  // RFC 0026: a calculation's measures (one-hop ones included), a nested one's
  // grain (RFC 0032: dimensions the query needn't select), and `other`'s fields.
  if (Array.isArray(source.calculations)) {
    for (const entry of source.calculations) {
      if (typeof entry !== "object" || entry === null) continue;
      for (const spec of Object.values(entry as Record<string, unknown>)) {
        if (typeof spec !== "object" || spec === null) continue;
        const record = spec as { measure?: unknown; measures?: unknown; grain?: unknown };
        add(record.measure);
        if (Array.isArray(record.measures)) record.measures.forEach(add);
        if (Array.isArray(record.grain)) record.grain.forEach(add);
      }
    }
  }
  const other = source.other as { dimension?: unknown; measure?: unknown } | undefined;
  add(other?.dimension);
  add(other?.measure);
  // Filters are expressions or flat comparisons: collect every field, however nested.
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (record.kind === "reference") add(record.name);
    // A flat `{field, operator, value}` filter names its field directly.
    if (typeof record.field === "string" && "operator" in record) add(record.field);
    Object.values(record).forEach(walk);
  };
  walk(source.filters);
  return names;
}

/**
 * Whether a query reaches only datasets in an embedded end user's permission
 * set. A one-hop `relationship.field` reads the relationship's target, so the
 * target must be allowed too; a name that isn't a relationship of this
 * dataset is refused the same way, so a hidden target and a missing one look
 * alike.
 */
export function reachesOnlyAllowedDatasets(
  dataset: AnyDataset,
  body: unknown,
  allowedDatasets: ReadonlySet<string>,
): boolean {
  const targets = new Map(
    dataset.relationships.map((relationship) => [
      String(relationship.name),
      String(relationship.target),
    ]),
  );
  return qualifiedNames(body).every((name) => {
    const target = targets.get(name.slice(0, name.indexOf(".")));
    return target !== undefined && allowedDatasets.has(target);
  });
}
