/** Every field of its kind, including ones a later release adds. */
export type ProtocolVisibleFields = '*' | readonly string[];

export interface ProtocolDatasetVisibility {
  readonly dimensions: ProtocolVisibleFields;
  readonly measures: ProtocolVisibleFields;
}

/**
 * Which datasets and fields a principal may see and query (RFC 0019).
 *
 * An allowlist: a dataset absent from `datasets` is hidden entirely, and a
 * field absent from its dataset's list is hidden. It narrows what the
 * contract publishes and never widens it.
 */
export interface ProtocolFieldVisibility {
  readonly kind: 'hypequery-field-visibility';
  readonly version: 1;
  readonly datasets: Readonly<Record<string, ProtocolDatasetVisibility>>;
}

/** What one dataset exposes under a visibility policy. */
export interface ProtocolVisibleDatasetFields {
  /** Local dimension names and one-hop `relationship.dimension` names. */
  readonly dimensions: ReadonlySet<string>;
  readonly measures: ReadonlySet<string>;
  /**
   * One-hop `relationship.measure` names: a base measure of a visible
   * relationship's target that the target's own entry lists. Whether the
   * relationship kind and aggregation let it be selected through the join is
   * decided by the consumer (RFC 0015), not here. Absent from records built
   * before this field existed; a consumer reads absent as none visible.
   */
  readonly relationshipMeasures?: ReadonlySet<string>;
  /** Declared filter names whose field is a visible dimension. */
  readonly filters: ReadonlySet<string>;
  /** Relationships whose join keys and target are visible; only these contribute joined fields. */
  readonly relationships: ReadonlySet<string>;
  /** Whether the dataset's time field may be grouped by (`by`). */
  readonly timeField: boolean;
  /**
   * Contract 3 segments whose predicate reads only visible local dimensions.
   * Selecting a segment filters by its dimensions, so one over a hidden
   * dimension would let a caller probe it. Absent before contract 3.
   */
  readonly segments?: ReadonlySet<string>;
}

export type ProtocolFieldVisibilityErrorCode = 'HQ_VISIBILITY_INVALID' | 'HQ_VISIBILITY_TOO_LARGE';
