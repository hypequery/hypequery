type KeyPair = { readonly from: string; readonly to: string };

/**
 * Every pair of a relationship's equality key. `from`/`to` mirror only the
 * first pair, for contracts written before composite keys; `keys`, when
 * present, is the full key the executor joins on.
 */
export function relationshipKeys(relationship: KeyPair & { readonly keys?: readonly KeyPair[] }) {
  return relationship.keys?.length
    ? relationship.keys
    : [{ from: relationship.from, to: relationship.to }];
}

/** One column as itself, several as a tuple, for `IN` against a column list. */
export const tupleOf = (columns: readonly string[]) =>
  columns.length === 1 ? columns[0]! : `(${columns.join(", ")})`;
