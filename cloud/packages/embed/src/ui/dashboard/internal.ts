/**
 * The app's dashboard surface (`@hypequery/embed/internal/dashboard`): the
 * renderer, plus the tile editor's draft helpers and editor shells the app's own
 * pages and tests use. Not a supported public entry point; it can change in
 * any release.
 */
export * from "./index";
export { TileEditorForm } from "./tile-editor/tile-editor";
export { DashboardTileEditor } from "./tile-editor/dashboard-tile-editor";
export type { SaveAsMeasureRequest } from "./tile-editor/save-as-measure";
export { EventTileEditor, EventTileEditorBody } from "./tile-editor/event-tile-editor";
export {
  filteredName,
  measureColumns,
  withoutMadeLabels,
  type FilteredMeasure,
} from "./tile-editor/tile-draft";
export {
  CALCULATION_CHOICES,
  calculationName,
  choiceBlocked,
  inputsFor,
  newCalculation,
  withoutInputs,
  type CalculationChoice,
  type MeasureShapes,
} from "./tile-editor/calculation-draft";
export { measureFilterBlocked, measureShapes } from "./tile-editor/field-options";
export {
  newHaving,
  newTopPerGroup,
  newTopValues,
  otherBlocked,
  topPerGroupBlocked,
  topPerGroupOf,
  topValuesBlocked,
  topValuesOf,
  withOperator,
  withTopPerGroup,
  withTopValues,
  type TopPerGroup,
  type TopValues,
} from "./tile-editor/result-draft";
