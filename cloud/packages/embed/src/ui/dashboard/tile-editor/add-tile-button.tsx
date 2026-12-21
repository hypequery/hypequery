"use client";

import { useState } from "react";
import { RiAddLine as Add } from "@remixicon/react";
import type { AnswerSource } from "../../index";
import { Button } from "../../button";
import type { DashboardTileContent } from "../lib/edits";
import type { ChartDisplay } from "../lib/document";
import type { DashboardDatasetFields } from "../lib/field-catalog";
import type { DashboardDatasetFilters } from "../lib/tile-query";
import { TileEditor } from "./tile-editor";
import type { DashboardFiltersInView } from "./tile-filters-editor";
import type { EventTile } from "../lib/event-tile";
import type { EventKind } from "../lib/event-tile-draft";
import { EventTileEditor, eventDatasetsOf } from "./event-tile-editor";
import { TileKindMenu } from "./tile-kind-menu";

/**
 * "Add tile": opens the tile editor empty. The new tile goes to
 * `onAdd`, which saves it as an `add_tile` edit.
 */
export function AddTileButton({
  fields,
  catalog,
  defaults,
  dashboardFilters,
  onAdd,
  onAddEvent,
  eventsDisabledReason,
  disabled,
  source,
  variant = "outline",
  className,
  onOpen,
}: {
  fields: readonly DashboardDatasetFields[];
  /** The filters each dataset offers, for the new tile's own filters. */
  catalog?: readonly DashboardDatasetFilters[];
  /** The dashboard's display defaults, so the preview reads like the grid. */
  defaults?: ChartDisplay;
  /** The dashboard's filters as the viewer sees them, for the Filters tab. */
  dashboardFilters?: DashboardFiltersInView;
  /** Resolves false when it didn't save, which keeps the editor open. */
  onAdd: (tile: DashboardTileContent) => void | Promise<unknown>;
  /** Adds a funnel or retention tile; with an event dataset, Add tile then asks which kind. */
  onAddEvent?: (tile: Omit<EventTile, "id">) => void | Promise<unknown>;
  /** Why funnels and retention can't be added now, e.g. the dashboard has the most it may. */
  eventsDisabledReason?: string | null;
  /** E.g. while a save is in flight, or the dashboard is full. */
  disabled?: boolean;
  source?: AnswerSource;
  variant?: "default" | "outline";
  className?: string;
  /** Opens the editor for the kind picked somewhere else, e.g. the app's own page, instead of a dialog. */
  onOpen?: (kind: "chart" | EventKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const [eventKind, setEventKind] = useState<EventKind | null>(null);
  const empty = fields.length === 0;
  const offersEvents = Boolean(onAddEvent) && eventDatasetsOf(fields).length > 0;
  /** A kind picked: the host's page for it (the app), else this dialog or the event one. */
  const pick = (kind: "chart" | EventKind) => {
    if (onOpen) return onOpen(kind);
    if (kind === "chart") setOpen(true);
    else setEventKind(kind);
  };
  const button = (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={className}
      disabled={disabled || empty}
      title={empty ? "Nothing on Published can be queried by members yet." : undefined}
      onClick={offersEvents ? undefined : () => pick("chart")}
    >
      <Add aria-hidden />
      Add tile
    </Button>
  );
  return (
    <>
      {offersEvents ? (
        <TileKindMenu eventsDisabledReason={eventsDisabledReason} onPick={pick}>
          {button}
        </TileKindMenu>
      ) : (
        button
      )}
      {onOpen ? null : (
        <TileEditor
          open={open}
          onOpenChange={setOpen}
          fields={fields}
          {...(catalog ? { catalog } : {})}
          {...(defaults ? { defaults } : {})}
          {...(dashboardFilters ? { dashboardFilters } : {})}
          source={source}
          onSave={onAdd}
        />
      )}
      {onAddEvent && !onOpen ? (
        <EventTileEditor
          open={eventKind !== null}
          onOpenChange={(next) => (next ? null : setEventKind(null))}
          kind={eventKind ?? "funnel"}
          fields={fields}
          {...(catalog ? { catalog } : {})}
          onSave={onAddEvent}
        />
      ) : null}
    </>
  );
}
