import { authorizedHistoryContext } from "@/lib/semantic-draft/evidence/query-history";
import type { JoinHint, JoinKey } from "@hypequery/onboard-engine/join-candidates";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
/** Historical equality has no direction: both priors must earn independent evidence. */
export async function authorizedHistoryJoinHints(
  organizationId: string,
  draft: SemanticDraft,
): Promise<JoinHint[]> {
  const context = await authorizedHistoryContext(organizationId, draft);
  const hints: JoinHint[] = [];
  const key = (reference: string): JoinKey | undefined => {
    const matches = draft.schema.tables.flatMap((table) =>
      table.columns
        .filter((column) => column.supported && reference === `${table.name}.${column.name}`)
        .map((column) => ({ table: table.name, column: column.name })),
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  for (const pattern of context?.patterns ?? [])
    for (const join of pattern.joins) {
      const left = key(join.left),
        right = key(join.right);
      if (!left || !right || left.table === right.table) continue;
      for (const [child, parent] of [
        [left, right],
        [right, left],
      ] as const)
        if (
          !hints.some(
            (hint) =>
              hint.child.table === child.table &&
              hint.child.column === child.column &&
              hint.parent.table === parent.table &&
              hint.parent.column === parent.column,
          )
        )
          hints.push({ child, parent, source: "query-history" });
      if (hints.length >= 60) return hints;
    }
  return hints;
}
