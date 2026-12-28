import { datasetSegments, isTimeMeasure, type AnyContract, type AnyMeasure } from "@/lib/contracts";
import {
  expressionReferenceNames,
  isApproximateMeasure,
  measureInputs,
  timeMeasureLabel,
} from "@/lib/datasets/contract-features";

export type CatalogField = {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  /** `confidential` or `restricted` in the model: worth a second look before sharing. */
  readonly sensitive: boolean;
};

/**
 * A measure as the editor offers it. A window or shift measure (contract 3)
 * is visible only with the measure it wraps and the time field; a derived one
 * only with every measure it uses, as Core's resolver (RFC 0019) decides.
 */
export type CatalogMeasure = CatalogField & {
  /** What kind of measure it is, when not a plain aggregate: "Rolling 7 days", "Approximate". */
  readonly kind?: string;
  /** The measures it is computed from, each of which must be visible too. */
  readonly measures?: readonly string[];
  /** True for a window or shift measure, which also needs the time field visible. */
  readonly needsTimeField?: boolean;
};

/**
 * A contract 3 segment. It isn't granted on its own: an end user may apply it
 * exactly when every dimension its condition reads is visible, so a segment
 * can't be used to probe a hidden dimension.
 */
export type CatalogSegment = {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  /** The dataset's own dimensions its condition reads. */
  readonly dimensions: readonly string[];
};

/** One published dataset, as a permission set editor offers it. */
export type CatalogDataset = {
  readonly name: string;
  readonly description?: string;
  /** Rows are scoped to the end user's tenant; otherwise every tenant sees the same rows. */
  readonly tenantScoped: boolean;
  /** The time field, which grouping by period and time measures need visible. */
  readonly timeField?: string;
  readonly dimensions: readonly CatalogField[];
  readonly measures: readonly CatalogMeasure[];
  /** Contract 3 only; none on a contract 2 dataset. */
  readonly segments?: readonly CatalogSegment[];
};

type Described = {
  readonly name: unknown;
  readonly label?: string;
  readonly description?: string;
  readonly sensitivity?: string;
};

function field(source: Described): CatalogField {
  const name = String(source.name);
  return {
    name,
    label: source.label?.trim() || name,
    ...(source.description ? { description: source.description } : {}),
    sensitive: source.sensitivity === "confidential" || source.sensitivity === "restricted",
  };
}

function measureKindLabel(measure: AnyMeasure): string | undefined {
  const approximate = isApproximateMeasure(measure);
  if (isTimeMeasure(measure))
    return `${timeMeasureLabel(measure)}${approximate ? " (approximate)" : ""}`;
  return approximate ? "Approximate" : undefined;
}

function catalogMeasure(measure: AnyMeasure): CatalogMeasure {
  const kind = measureKindLabel(measure);
  return {
    ...field(measure as Described),
    ...(kind ? { kind } : {}),
    measures: measureInputs(measure),
    needsTimeField: isTimeMeasure(measure),
  };
}

/**
 * The datasets and fields a permission set can grant, from the Published
 * contract (2 or 3): each dataset's own dimensions and measures (one-hop
 * fields follow from the datasets they join to, RFC 0018), in contract order,
 * with what each measure depends on and the segments the dimensions unlock.
 */
export function embedFieldCatalog(deployment: AnyContract | undefined): CatalogDataset[] {
  return (deployment?.datasets ?? []).map((dataset) => ({
    name: String(dataset.name),
    ...(dataset.description ? { description: dataset.description } : {}),
    tenantScoped: dataset.tenant.kind === "required",
    ...(dataset.timeField ? { timeField: String(dataset.timeField) } : {}),
    dimensions: dataset.dimensions.map((dimension) => field(dimension)),
    measures: (dataset.measures as readonly AnyMeasure[]).map(catalogMeasure),
    segments: datasetSegments(dataset).map((segment) => ({
      ...field(segment),
      dimensions: expressionReferenceNames(segment.predicate),
    })),
  }));
}
