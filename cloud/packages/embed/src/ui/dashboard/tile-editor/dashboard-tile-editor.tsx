"use client";

import { useMemo, useState } from "react";
import { ErrorNotice } from "../../error-notice";
import { useDashboardView } from "../filters/use-dashboard-view";
import type { ChartDisplay } from "../lib/document";
import { applyDashboardEdit, type DashboardEdit, type DashboardTileContent } from "../lib/edits";
import type { DashboardDatasetFields } from "../lib/field-catalog";
import type { DashboardRecord } from "../lib/record";
import type { DashboardDatasetFilters } from "../lib/tile-query";
import { defaultView } from "../lib/view-state";
import { useDashboardSource } from "../source";
import type { SaveAsMeasureRequest } from "./save-as-measure";
import { TileEditorForm, type TileEditorTab } from "./tile-editor";
import { EventTileEditorBody } from "./event-tile-editor";
import { withEventTile, withEventTileChanged, type EventTile } from "../lib/event-tile";
import type { EventKind } from "../lib/event-tile-draft";
import type { AnalysisDocument } from "../lib/document";

/**
 * One dashboard's tile editor away from the dashboard, e.g. on a page of its
 * own (the app): the same form as the dialog, with the dashboard's filters as
 * the viewer saw them (`view`, the dashboard's query string), saved as the
 * one edit over the revision it opened on. A save refused because the
 * dashboard changed since keeps the editor open and says so.
 */
export function DashboardTileEditor({
  dashboard,
  tileId,
  initialTab,
  fields,
  catalog,
  view = "",
  onSaved,
  onCancel,
  onDirty,
  formId,
  actionsSlot,
  kind,
  onSaveAsMeasure,
}: {
  dashboard: DashboardRecord;
  /** The tile to change, a chart or an event tile; null adds a new one. */
  tileId: string | null;
  /** A new funnel or retention tile; a chart when absent. */
  kind?: EventKind;
  initialTab?: TileEditorTab;
  fields: readonly DashboardDatasetFields[];
  catalog: readonly DashboardDatasetFilters[];
  /** The viewer's view of the dashboard, as its query string, for the Filters tab. */
  view?: string;
  /** The dashboard as saved, with the tile in it. */
  onSaved: (saved: DashboardRecord) => void;
  onCancel: () => void;
  onDirty?: (dirty: boolean) => void;
  /** The form's id, so the host can save it from outside, e.g. as the page closes. */
  formId?: string;
  /** Where Cancel and Save go, e.g. the page's header; at the form's foot when absent. */
  actionsSlot?: HTMLElement | null;
  /** Saves a tile's filtered measure or ratio into the host's model. */
  onSaveAsMeasure?: (request: SaveAsMeasureRequest) => void;
}) {
  const source = useDashboardSource();
  const document = dashboard.document;
  const tile = tileId ? document.tiles.find((item) => item.id === tileId) : undefined;
  const defaults = useMemo(
    () => defaultView({ filters: document.filters, dateRange: document.dateRange }),
    [document.filters, document.dateRange],
  );
  // Read only: the page shows the dashboard's view, it doesn't change it.
  const location = useMemo(() => ({ search: view, replace: () => {} }), [view]);
  const { view: shown } = useDashboardView(defaults, location);
  const [stale, setStale] = useState<string | null>(null);

  // A filter's label as the dashboard's filter bar names it: the first dataset's that has it.
  const labels = new Map<string, string>();
  const datasets = new Set([...document.tiles.map((item) => item.dataset)]);
  for (const entry of catalog)
    if (datasets.has(entry.dataset))
      for (const option of entry.filters)
        if (!labels.has(option.name)) labels.set(option.name, option.label);
  const display: ChartDisplay | undefined = document.display;

  const eventTile = tileId ? document.eventTiles?.find((item) => item.id === tileId) : undefined;
  /** Saves the document with the one change, over the revision this opened on. */
  const persist = async (next: AnalysisDocument) => {
    setStale(null);
    const result = await source.save(dashboard.id, next, dashboard.revision);
    if (!result.ok) {
      setStale(
        result.current
          ? "The dashboard changed since this editor opened. Copy what you need, then reload to edit the newest version."
          : result.message,
      );
      return false;
    }
    onSaved(result.value);
    return true;
  };
  const save = (content: DashboardTileContent) => {
    const edit: DashboardEdit = tile
      ? { op: "update_tile", tileId: tile.id, tile: content }
      : { op: "add_tile", tile: content };
    return persist(applyDashboardEdit(document, edit));
  };
  const saveEvent = (content: Omit<EventTile, "id">) =>
    persist(
      eventTile
        ? withEventTileChanged(document, eventTile.id, content)
        : withEventTile(document, content),
    );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      {stale ? <ErrorNotice message={stale} /> : null}
      {eventTile || kind ? (
        <EventTileEditorBody
          kind={eventTile?.operation.kind ?? kind ?? "funnel"}
          fields={fields}
          catalog={catalog}
          {...(eventTile ? { initial: eventTile } : {})}
          onSave={saveEvent}
          onCancel={onCancel}
          {...(onDirty ? { onDirty } : {})}
          {...(formId ? { formId } : {})}
          actionsSlot={actionsSlot}
        />
      ) : (
        <TileEditorForm
          fields={fields}
          catalog={catalog}
          initial={tile}
          {...(initialTab ? { initialTab } : {})}
          defaults={display}
          dashboardFilters={{
            view: shown,
            pinned: document.pinnedFilters ?? [],
            label: (name) => labels.get(name) ?? name,
          }}
          fieldPane
          source={undefined}
          saveLabel={undefined}
          onSave={save}
          onCancel={onCancel}
          {...(onDirty ? { onDirty } : {})}
          {...(formId ? { id: formId } : {})}
          actionsSlot={actionsSlot}
          {...(onSaveAsMeasure ? { onSaveAsMeasure } : {})}
        />
      )}
    </div>
  );
}
