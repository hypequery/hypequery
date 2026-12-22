"use client";

import { useRef, useState } from "react";
import type { DashboardRecord, DashboardResult } from "./lib/record";
import type { DashboardSource } from "./source";
import type { AnalysisDocument } from "./lib/document";
import { applyDashboardEdit, type DashboardEdit } from "./lib/edits";
import type { DashboardViewState } from "./lib/view-state";
import { sharedFilterNames } from "./lib/tile-query";

/**
 * A saved dashboard carries no live state; keep what is still known (broken
 * tiles and filters that remain) until the next read reports it afresh.
 */
function withLiveState(saved: DashboardRecord, known: DashboardRecord): DashboardRecord {
  const tiles = new Set(saved.document.tiles.map((tile) => tile.id));
  const filters = new Set(sharedFilterNames(saved.document.filters));
  return {
    ...saved,
    brokenTiles: (known.brokenTiles ?? []).filter((broken) => tiles.has(broken.tileId)),
    brokenFilters: (known.brokenFilters ?? []).filter((name) => filters.has(name)),
  };
}

/** Something waiting its turn: one save, restore or read runs at a time, in order. */
type Operation =
  | {
      readonly kind: "change";
      readonly apply: (document: AnalysisDocument) => AnalysisDocument;
      readonly settle: (saved: boolean) => void;
    }
  | {
      readonly kind: "restore";
      readonly revision: number;
      readonly settle: (saved: boolean) => void;
    }
  | { readonly kind: "read"; readonly settle: () => void };

/**
 * The page's dashboard as one state: what the server last confirmed, the
 * operations still to run (the first may be running), and whether saving is
 * held because someone else saved first (`stale`) or the last save failed.
 * What's on screen is `confirmed` with every change still waiting applied.
 */
type DashboardMachine = {
  readonly confirmed: DashboardRecord;
  readonly queue: readonly Operation[];
  /** The first operation in `queue` has started. */
  readonly running: boolean;
  /** Someone else's dashboard, when a save was refused (409); saving waits for Reload. */
  readonly stale: DashboardRecord | null;
  readonly error: string | null;
};

type DashboardStatus = "idle" | "saving" | "stale" | "error";

function dashboardStatus(machine: DashboardMachine): DashboardStatus {
  if (machine.stale) return "stale";
  // The running operation stays first in the queue until it finishes.
  if (machine.queue.some((operation) => operation.kind !== "read")) return "saving";
  return machine.error ? "error" : "idle";
}

/** The dashboard as shown: confirmed, with each change not yet saved applied in order. */
function shownDashboard(machine: DashboardMachine): DashboardRecord {
  const changes = machine.queue.filter((operation) => operation.kind === "change");
  if (!changes.length) return machine.confirmed;
  const document = changes.reduce(
    (current, operation) => operation.apply(current),
    machine.confirmed.document,
  );
  return { ...machine.confirmed, title: document.title, document };
}

/**
 * The dashboard as this page edits it. Each edit shows at once; edits made
 * while a save runs wait for it and then save on top of what it saved, so a
 * member never conflicts with themselves and no edit is dropped. A refused
 * (stale) save rolls back and holds the current dashboard until the member
 * reloads; reads that answer after a newer save are ignored.
 */
export function useDashboard(initial: DashboardRecord, source: DashboardSource) {
  const [state, setState] = useState<DashboardMachine>(() => ({
    confirmed: initial,
    queue: [],
    running: false,
    stale: null,
    error: null,
  }));
  // The same state, read synchronously by the operations as they run and finish.
  const machine = useRef(state);

  function update(next: (current: DashboardMachine) => DashboardMachine) {
    machine.current = next(machine.current);
    setState(machine.current);
  }

  /** Drops every waiting operation, e.g. once saving is held: none of them will save. */
  function dropQueue(current: DashboardMachine): DashboardMachine {
    for (const operation of current.queue) {
      if (operation.kind === "read") operation.settle();
      else operation.settle(false);
    }
    return { ...current, queue: [] };
  }

  /** A read lands only if nothing newer has been confirmed since it was asked for. */
  function adopt(read: DashboardRecord) {
    update((current) =>
      read.revision < current.confirmed.revision ? current : { ...current, confirmed: read },
    );
  }

  function finish(
    taken: readonly Operation[],
    result: DashboardResult<DashboardRecord>,
    { reread = false } = {},
  ) {
    update((current) => {
      const rest = current.queue.slice(taken.length);
      if (result.ok) {
        const confirmed = withLiveState(result.value, current.confirmed);
        return {
          ...current,
          confirmed,
          // A restore can bring back tiles whose fields have since changed.
          queue: reread ? [{ kind: "read", settle: () => {} }, ...rest] : rest,
          running: false,
        };
      }
      // Only the changes not yet saved roll back; sharing and live state stay as they are.
      const failed = { ...current, queue: rest, running: false };
      if (result.status === 409 && result.current)
        return dropQueue({ ...failed, stale: result.current });
      // The changes waiting were made on top of the one that failed, so they go too.
      return dropQueue({ ...failed, error: result.message });
    });
    for (const operation of taken) if (operation.kind !== "read") operation.settle(result.ok);
    pump();
  }

  /** Starts the next operation, unless one is running or saving is held. */
  function pump() {
    const current = machine.current;
    if (current.running || current.stale || !current.queue.length) return;
    const first = current.queue[0]!;
    const { confirmed } = current;
    if (first.kind === "read") {
      update((value) => ({ ...value, running: true }));
      void source.read(confirmed.id).then((live) => {
        update((value) => ({ ...value, queue: value.queue.slice(1), running: false }));
        if (live.ok) adopt(live.value);
        first.settle();
        pump();
      });
      return;
    }
    update((value) => ({ ...value, running: true, error: null }));
    if (first.kind === "restore") {
      const restore = source.restore;
      void (
        restore
          ? restore(confirmed.id, first.revision, confirmed.revision)
          : Promise.resolve<DashboardResult<DashboardRecord>>({
              ok: false,
              status: 405,
              message: "Versions can't be restored here.",
            })
      ).then((result) => finish([first], result, { reread: true }));
      return;
    }
    // Every change waiting saves together, on top of what the server last confirmed.
    const changes: Operation[] = [];
    for (const operation of current.queue) {
      if (operation.kind !== "change") break;
      changes.push(operation);
    }
    const document = shownDashboard({ ...current, queue: changes }).document;
    void source
      .save(confirmed.id, document, confirmed.revision)
      .then((result) => finish(changes, result));
  }

  /** Queues an operation behind any running one; resolves once it has run. */
  function enqueue<T>(make: (settle: (value: T) => void) => Operation): Promise<T> {
    return new Promise<T>((resolve) => {
      update((current) => ({ ...current, queue: [...current.queue, make(resolve)] }));
      pump();
    });
  }

  /** Shows a changed document at once and saves it after any save already running. */
  function change(apply: (document: AnalysisDocument) => AnalysisDocument): Promise<boolean> {
    if (machine.current.stale) return Promise.resolve(false);
    return enqueue<boolean>((settle) => ({ kind: "change", apply, settle }));
  }

  const status = dashboardStatus(state);
  return {
    dashboard: shownDashboard(state),
    status,
    saving: status === "saving",
    stale: state.stale !== null,
    error: state.error,
    /**
     * Applies one edit and saves it once any running save is done; edits
     * waiting compose in order. Resolves whether it saved, e.g. for the tile
     * editor's Save; false at once while the page is stale.
     */
    edit(edit: DashboardEdit): Promise<boolean> {
      return change((document) => applyDashboardEdit(document, edit));
    },
    /**
     * Saves a viewer's filters and date range as the dashboard's default view,
     *for everyone who opens it. Resolves whether it saved.
     */
    saveDefaultView(view: DashboardViewState) {
      return change((current) => {
        const document: AnalysisDocument = { ...current, filters: [...view.filters] };
        delete document.dateRange;
        return { ...document, ...(view.dateRange ? { dateRange: view.dateRange } : {}) };
      });
    },
    /**
     * Changes the document as it stands when the change saves, after any edit
     * waiting (funnel and retention tiles, which have no edit operation).
     */
    apply(next: (document: AnalysisDocument) => AnalysisDocument): Promise<boolean> {
      return change(next);
    },
    /** Saves a whole document over the current one, e.g. an earlier version brought back. */
    replace(document: AnalysisDocument): Promise<boolean> {
      return change(() => document);
    },
    restore(revision: number): Promise<void> {
      if (machine.current.stale) return Promise.resolve();
      return enqueue<boolean>((settle) => ({ kind: "restore", revision, settle })).then(
        () => undefined,
      );
    },
    /** Adopts the dashboard someone else saved, then reads which tiles can run. */
    async reload() {
      const { stale } = machine.current;
      if (!stale) return;
      update((current) => ({
        ...current,
        confirmed: withLiveState(stale, current.confirmed),
        stale: null,
        error: null,
      }));
      await enqueue<void>((settle) => ({ kind: "read", settle }));
    },
    /** Shares the member's own dashboard with the project, read-only, or stops sharing it. */
    async setShared(shared: boolean) {
      update((current) => ({ ...current, error: null }));
      if (!source.setShared) return;
      const result = await source.setShared(machine.current.confirmed.id, shared);
      if (!result.ok) {
        update((current) => ({ ...current, error: result.message }));
        return;
      }
      const { mine, sharedAt } = result.value;
      update((current) => ({
        ...current,
        confirmed: { ...current.confirmed, mine, shared: result.value.shared, sharedAt },
      }));
    },
    /** Makes the member a private, editable copy; resolves its id, or null with the error shown. */
    async duplicate() {
      update((current) => ({ ...current, error: null }));
      if (!source.duplicate) return null;
      const result = await source.duplicate(machine.current.confirmed.id);
      if (result.ok) return result.value.id;
      update((current) => ({ ...current, error: result.message }));
      return null;
    },
    /** Reads the dashboard again, e.g. after the assistant changed it, once any running save is done. */
    async refresh() {
      if (machine.current.stale) return;
      await enqueue<void>((settle) => ({ kind: "read", settle }));
    },
    dismissError: () => update((current) => ({ ...current, error: null })),
  };
}

export type DashboardState = ReturnType<typeof useDashboard>;
