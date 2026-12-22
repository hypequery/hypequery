import {
  DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS,
  type ProtocolDatasetFilter,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { dependentsIssue, editText as text, matchOriginals, withCopy } from "./item-edits";
import { z } from "zod";
import type { GateIssue } from "../checks/gate-types";
import { filterDependents } from "../contract/filter-dependencies";
import type { FilterEdit } from "../contract/filter-input";
import { datasetAllowedFilters, isDatasetV3, withAllowedFilters } from "@/lib/contracts";
export const filterEditSchema = z
  .object({
    originalName: text.optional(),
    name: text,
    field: text,
    operators: z.array(text).max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems),
    label: text,
    description: text,
  })
  .strict();
export function applyFilterEdits(
  contract: ProtocolDeploymentContractAnyVersion,
  index: number,
  edits: readonly FilterEdit[],
) {
  const dataset = contract.datasets[index]!;
  const originals = new Map(
    datasetAllowedFilters(dataset).map((filter) => [String(filter.name), filter]),
  );
  const issues: GateIssue[] = [];
  const originalOf = matchOriginals(originals, "filter", issues);
  const path = `$.datasets[${index}].${isDatasetV3(dataset) ? "allowedFilters" : "filters"}`;
  const filters = edits.map((edit, row) => {
    const original = originalOf(edit.originalName, `${path}[${row}].name`);
    const filter = {
      ...original,
      name: edit.name,
      field: edit.field,
      operators: [...edit.operators],
    };
    return withCopy(filter, edit, ["label", "description"]);
  });
  for (const original of datasetAllowedFilters(dataset)) {
    if (edits.some((edit) => edit.originalName === original.name && edit.name === original.name))
      continue;
    const issue = dependentsIssue(
      original.name,
      filterDependents(contract, dataset.name, original.name),
      path,
    );
    if (issue) issues.push(issue);
  }
  // A filter on a dimension makes it filterable (the Filterable setting is the one switch).
  const fields = new Set(filters.map((filter) => filter.field));
  const dimensions = dataset.dimensions.map((dimension) =>
    fields.has(dimension.name) && !dimension.filterable
      ? { ...dimension, filterable: true }
      : dimension,
  );
  return {
    dataset: withAllowedFilters(
      { ...dataset, dimensions },
      filters as unknown as ProtocolDatasetFilter[],
    ),
    issues,
  };
}
