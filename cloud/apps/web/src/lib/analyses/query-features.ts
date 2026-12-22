import type { QueryFeatures } from "@hypequery/embed/internal/dashboard-lib/query-protocol";
import type { AnyContract } from "@/lib/contracts";

export type { QueryFeatures };

/**
 * What queries on a release may use, decided in one place for run_query, the
 * prompts and dashboard tiles. Core runs RFC 0026 calculations, `limitBy` and
 * `other` on every release through semantic invocation 2, contract 2
 * included, so every release gets expression extension 2's query grammar.
 * Segments still apply only where a dataset declares them; the data plane
 * refuses the rest by name.
 */
export function queryFeaturesFor(
  release: Pick<AnyContract, "version"> | null | undefined,
): QueryFeatures {
  void release;
  return { extension: 2, calculations: true };
}
