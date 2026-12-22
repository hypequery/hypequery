type Key = { readonly table: string; readonly column: string };

/**
 * A join as `child.table.column → parent.table.column`. Model-facing, and
 * part of the join ledger's claims (whose hashes are entry ids): never reword.
 */
export const joinLabel = ({ child, parent }: { readonly child: Key; readonly parent: Key }) =>
  `${child.table}.${child.column} → ${parent.table}.${parent.column}`;
