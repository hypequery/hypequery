import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { plural } from "@/lib/text/format";

/** A draft's datasets and measures, counted in words. */
export function modelSize({ datasets }: DraftState["draft"]) {
  const measures = datasets.reduce((total, dataset) => total + dataset.measures.length, 0);
  return `${plural(datasets.length, "dataset")} · ${plural(measures, "measure")}`;
}
