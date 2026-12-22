import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { dimensionDependents, editorDependentLabels } from "../contract/dimension-dependencies";
import { dependentsIssue, editText as text, matchOriginals, withCopy } from "./item-edits";
import { moveFieldFilter, withoutFieldFilters } from "../contract/field-filters";
import {
  isTupleElementField,
  tupleElementOfSource,
  tupleElementSource,
} from "@hypequery/onboard-engine/tuple-elements";
import { z } from "zod";
import { dimensionEditOf, type DimensionEdit } from "../contract/dimension-input";
import { withAllowedFilters } from "@/lib/contracts";

type DimensionType =
  ProtocolDeploymentContractAnyVersion["datasets"][number]["dimensions"][number]["type"];
import type { GateIssue } from "../checks/gate-types";
export const dimensionEditSchema = z
  .object({
    originalName: text.optional(),
    name: text,
    type: text,
    field: text,
    label: text,
    description: text,
    filterable: z.boolean(),
    groupable: z.boolean(),
  })
  .strict();

/** Preserve definitions outside the editable column controls; references are never silently renamed. */
export function applyDimensionEdits(
  contract: ProtocolDeploymentContractAnyVersion,
  index: number,
  edits: readonly DimensionEdit[],
) {
  const dataset = contract.datasets[index]!;
  const originals = new Map(
    dataset.dimensions.map((dimension) => [dimension.name as string, dimension]),
  );
  const issues: GateIssue[] = [];
  const originalOf = matchOriginals(originals, "dimension", issues);
  const path = `$.datasets[${index}]`;
  const dimensions = edits.map((edit, row) => {
    const at = `${path}.dimensions[${row}]`;
    const original = originalOf(edit.originalName, `${at}.name`);
    if (
      original?.source.kind === "sql-expression" &&
      !tupleElementOfSource(original.source, original.type)
    ) {
      const unchanged = dimensionEditOf(original);
      if (
        Object.keys(unchanged).some(
          (key) => edit[key as keyof DimensionEdit] !== unchanged[key as keyof DimensionEdit],
        )
      )
        issues.push({
          path: `${at}.source`,
          message: "SQL dimensions are read-only here. SQL authoring is a separate feature.",
        });
      return original;
    }
    const dimension = {
      ...original,
      name: edit.name,
      type: edit.type,
      // Gate 2 checks a `column.element` field names a tuple element of this type.
      source: isTupleElementField(edit.field)
        ? tupleElementSource(edit.field, edit.type as DimensionType)
        : { kind: "column", column: edit.field },
      filterable: edit.filterable,
      groupable: edit.groupable,
    };
    return withCopy(dimension, edit, ["label", "description"]);
  });
  // Removing a semantic name must not fall back to a same-named physical column or change other definitions.
  for (const original of dataset.dimensions) {
    if (edits.some((edit) => edit.originalName === original.name && edit.name === original.name))
      continue;
    const name: string = original.name;
    const issue = dependentsIssue(
      name,
      editorDependentLabels(dimensionDependents(contract, dataset.name, name)),
      `${path}.dimensions`,
    );
    if (issue) issues.push(issue);
  }
  // A dimension's own filter follows a rename; turning Filterable off removes its filters.
  let next = { ...dataset, dimensions } as typeof dataset;
  edits.forEach((edit, row) => {
    const original = edit.originalName === undefined ? undefined : originals.get(edit.originalName);
    if (original && original.name !== edit.name)
      next = withAllowedFilters(next, moveFieldFilter(next, original.name, edit.name));
    if (!dimensions[row]!.filterable)
      next = withAllowedFilters(next, withoutFieldFilters(next, edit.name));
  });
  for (const original of dataset.dimensions)
    if (!edits.some((edit) => edit.originalName === original.name))
      next = withAllowedFilters(next, moveFieldFilter(next, original.name, null));
  return { dataset: next, issues };
}
