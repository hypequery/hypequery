import {
  RiCalendarLine as Calendar,
  RiHashtag as NumberIcon,
  RiMoneyDollarCircleLine as Currency,
  RiPercentLine as Percent,
  RiText as TextIcon,
  RiToggleLine as BooleanIcon,
  type RemixiconComponentType,
} from "@remixicon/react";
import type { CatalogDimension, CatalogMeasure } from "../lib/field-catalog";

type Icon = RemixiconComponentType;

/** A field as the picker lists it: its label, what it is, and what kind of value. */
export type FieldOption = {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly icon: Icon;
  /** The kind of value, e.g. "Currency", for the icon's tooltip. */
  readonly kind: string;
};

/** Options under one heading: a dataset's own fields have none, a relationship's are named. */
export type FieldGroup = { readonly heading: string | null; readonly options: FieldOption[] };

export const isTimeType = (type: string) => type === "timestamp" || type === "date";

const NUMBER_TYPES = /^(number|int|integer|float|double|decimal|bigint|u?int\d*|float\d*)$/i;

function dimensionKind(type: string): { icon: Icon; kind: string } {
  if (isTimeType(type)) return { icon: Calendar, kind: "Date" };
  if (type === "boolean") return { icon: BooleanIcon, kind: "Yes or no" };
  if (NUMBER_TYPES.test(type)) return { icon: NumberIcon, kind: "Number" };
  return { icon: TextIcon, kind: "Text" };
}

function measureKind(measure: CatalogMeasure): { icon: Icon; kind: string } {
  if (measure.format?.kind === "currency")
    return { icon: Currency, kind: measure.format.currency ?? "Currency" };
  if (measure.format?.kind === "percent") return { icon: Percent, kind: "Percent" };
  return { icon: NumberIcon, kind: "Number" };
}

const described = (description: string | undefined) => (description ? { description } : {});

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A joined field's label without the catalog's "(customer)" suffix,
 * since the picker groups it under its relationship instead.
 */
function ownLabel(field: { readonly label: string }, relationship: string) {
  const suffix = ` (${relationship})`;
  return field.label.endsWith(suffix) ? field.label.slice(0, -suffix.length) : field.label;
}

/** The dataset's own fields first, then each relationship's under its name. */
function grouped<Field extends { readonly name: string; readonly label: string }>(
  fields: readonly Field[],
  joined: (field: Field) => boolean,
  option: (field: Field) => Omit<FieldOption, "name" | "label">,
): FieldGroup[] {
  const groups = new Map<string | null, FieldOption[]>([[null, []]]);
  for (const field of fields) {
    const relationship = joined(field) ? field.name.split(".")[0]! : null;
    const entry: FieldOption = {
      name: field.name,
      label: relationship ? ownLabel(field, relationship) : field.label,
      ...option(field),
    };
    groups.set(relationship, [...(groups.get(relationship) ?? []), entry]);
  }
  return [...groups].map(([relationship, options]) => ({
    heading: relationship === null ? null : titleCase(relationship),
    options,
  }));
}

/** The dataset's own measures first, then each relationship's under its name. */
export function measureOptions(measures: readonly CatalogMeasure[]): FieldGroup[] {
  return grouped(
    measures,
    (measure) => Boolean(measure.joined),
    (measure) => ({ ...described(measure.description), ...measureKind(measure) }),
  );
}

/** The dataset's own dimensions first, then each relationship's under its name. */
export function dimensionOptions(dimensions: readonly CatalogDimension[]): FieldGroup[] {
  return grouped(
    dimensions,
    (dimension) => dimension.joined,
    (dimension) => ({ ...described(dimension.description), ...dimensionKind(dimension.type) }),
  );
}

/** The measures of a catalog reached through a relationship, which calculations can't read. */
export const joinedMeasureNames = (measures: readonly CatalogMeasure[] | undefined) =>
  new Set((measures ?? []).filter((measure) => measure.joined).map((measure) => measure.name));

/** Why a joined measure can't take its own filter or a calculation. */
export const JOINED_MEASURE_REASON =
  "Measures from a related dataset can't be filtered or calculated on: pick one of this dataset's own.";

/** Aggregations Core won't filter per measure: a latest or earliest value, a merged state. */
const UNFILTERABLE = new Set(["argMax", "argMin", "merge"]);

/**
 * Why a measure can't take its own filter, or null when it can. Core filters
 * only the dataset's own base measures, and not one that picks a single
 * row's value (`argMax`, `argMin`) or merges stored states.
 */
export function measureFilterBlocked(measure: CatalogMeasure | undefined): string | null {
  if (!measure) return null;
  if (measure.joined) return JOINED_MEASURE_REASON;
  if (measure.kind !== undefined)
    return "This measure is calculated from others, so it can't take its own filter: filter the tile instead.";
  if (measure.aggregation !== undefined && UNFILTERABLE.has(measure.aggregation))
    return measure.aggregation === "merge"
      ? "This measure merges stored totals, so it can't take its own filter: filter the tile instead."
      : "This measure takes one row's value (the latest or earliest), so it can't take its own filter: filter the tile instead.";
  return null;
}

/** The picked measures' aggregations and kinds, for the calculations each may take. */
export function measureShapes(measures: readonly CatalogMeasure[] | undefined) {
  return new Map(
    (measures ?? []).map((measure) => [
      measure.name,
      {
        ...(measure.aggregation !== undefined ? { aggregation: measure.aggregation } : {}),
        ...(measure.kind !== undefined ? { kind: measure.kind } : {}),
        ...(measure.overTime ? { overTime: true } : {}),
      },
    ]),
  );
}

/** Matches the search on the label, the raw name, the description or the group. */
export function filterGroups(
  groups: readonly FieldGroup[],
  search: string,
  hidden: ReadonlySet<string>,
): FieldGroup[] {
  const needle = search.trim().toLowerCase();
  return groups
    .map((group) => ({
      heading: group.heading,
      options: group.options.filter(
        (option) =>
          !hidden.has(option.name) &&
          (!needle ||
            [option.label, option.name, option.description ?? "", group.heading ?? ""].some(
              (text) => text.toLowerCase().includes(needle),
            )),
      ),
    }))
    .filter((group) => group.options.length > 0);
}

/** A picked field's chip label: the catalog's label, its relationship after it when joined. */
export function chipLabel(groups: readonly FieldGroup[], name: string) {
  for (const group of groups) {
    const option = group.options.find((item) => item.name === name);
    if (option) return group.heading ? `${option.label} (${group.heading})` : option.label;
  }
  return name;
}
