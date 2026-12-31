"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RiArrowLeftSLine as Back } from "@remixicon/react";
import {
  DashboardSourceProvider,
  DashboardTileEditor,
  type DashboardDatasetFields,
  type DashboardDatasetFilters,
  type SaveAsMeasureRequest,
  type TileEditorTab,
} from "@hypequery/embed/internal/dashboard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PaneHeader } from "@/components/ui/pane-header";
import { DashboardThemeScope } from "@/components/dashboards/theme/dashboard-theme-scope";
import type { DashboardJson } from "@/lib/dashboards/client";
import type { DashboardThemeInput } from "@/lib/dashboards/theme";
import { cloudDashboardSource } from "./cloud-source";
import { SaveAsMeasureDialog } from "./save-as-measure-dialog";

const FORM_ID = "tile-editor-form";

/**
 * The tile editor on a page of its own: the dashboard's editor with
 * the room a dialog didn't have, saved over the revision it opened on. Save
 * goes `back`. Leaving with unsaved changes (the breadcrumb, Cancel or the
 * browser's Back) asks to apply or discard them first; a reload or a closed
 * tab gets the browser's own prompt.
 */
export function TileEditorPage({
  dashboard,
  catalog,
  fields,
  tileId,
  tab,
  view,
  back,
  theme,
  kind,
  canSaveMeasures = false,
  canViewSql = false,
}: {
  dashboard: DashboardJson;
  catalog: readonly DashboardDatasetFilters[];
  fields: readonly DashboardDatasetFields[];
  /** The tile to change; null adds one. */
  tileId: string | null;
  /** The tab asked for; absent, the editor opens on its own first. */
  tab?: TileEditorTab;
  /** The dashboard's filters as the member saw them, as its query string. */
  view: string;
  /** Where Save and Cancel return. */
  back: string;
  theme?: DashboardThemeInput | null;
  /** A new funnel or retention tile; a chart when absent. */
  kind?: "funnel" | "retention";
  /** The member may write measures into a draft: a model editor, on a project not managed in code. */
  canSaveMeasures?: boolean;
  /** The preview can show the SQL the tile runs (`query:view-sql`). */
  canViewSql?: boolean;
}) {
  const router = useRouter();
  // Only the owner reaches this page, so the source may save.
  const source = useMemo(() => cloudDashboardSource(true, { sql: canViewSql }), [canViewSql]);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  // Cancel and Save sit in the header, beside the breadcrumb.
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [saving, setSaving] = useState<SaveAsMeasureRequest | null>(null);
  const dirtyRef = useRef(false);
  const markDirty = useCallback((next: boolean) => {
    dirtyRef.current = next;
    setDirty(next);
  }, []);
  // A history entry of this same page while there are changes, so the
  // browser's Back lands here and can ask first.
  const guarded = useRef(false);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    if (!guarded.current) {
      window.history.pushState(window.history.state, "", window.location.href);
      guarded.current = true;
    }
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    const onPop = () => {
      if (!guarded.current) return;
      if (dirtyRef.current) {
        // Back again onto this page, and ask.
        window.history.pushState(window.history.state, "", window.location.href);
        setAsking(true);
      } else {
        // The changes were undone: Back means back.
        guarded.current = false;
        window.history.back();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** Goes back, over the guard entry when there is one rather than beside it. */
  const leave = () => {
    setAsking(false);
    markDirty(false);
    if (guarded.current) {
      guarded.current = false;
      router.replace(back);
    } else router.push(back);
  };
  const requestLeave = () => (dirtyRef.current ? setAsking(true) : leave());
  const apply = () => {
    const form = document.getElementById(FORM_ID);
    if (form instanceof HTMLFormElement) form.requestSubmit();
    setAsking(false);
  };
  const title = tileId ? "Edit tile" : "Add tile";

  return (
    <DashboardThemeScope theme={theme} page>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PaneHeader>
          <Link
            href={back}
            onClick={(event) => {
              if (!dirtyRef.current) return;
              event.preventDefault();
              setAsking(true);
            }}
            className="flex min-w-0 items-center gap-1 text-base text-muted-foreground hover:text-foreground"
          >
            <Back aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{dashboard.title}</span>
          </Link>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <h1 className="shrink-0 text-base font-semibold">{title}</h1>
          <div ref={setActions} className="ml-auto flex shrink-0 items-center gap-2" />
        </PaneHeader>
        <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-3 p-4">
          <DashboardSourceProvider source={source}>
            <DashboardTileEditor
              dashboard={dashboard}
              tileId={tileId}
              {...(tab ? { initialTab: tab } : {})}
              fields={fields}
              catalog={catalog}
              view={view}
              formId={FORM_ID}
              actionsSlot={actions}
              {...(kind ? { kind } : {})}
              {...(canSaveMeasures ? { onSaveAsMeasure: setSaving } : {})}
              onDirty={markDirty}
              onCancel={requestLeave}
              onSaved={() => {
                leave();
                // The dashboard reads again, with the tile as saved.
                router.refresh();
              }}
            />
          </DashboardSourceProvider>
        </div>
      </div>
      <SaveAsMeasureDialog request={saving} onClose={() => setSaving(null)} />
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Apply your changes?</DialogTitle>
            <DialogDescription className="sr-only">
              This tile has changes that aren&apos;t saved.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={leave}>
              Discard changes
            </Button>
            {/* Saves the editor's own form, as Save tile does; it goes back once saved.
                Submitted before the prompt closes: a submit button that unmounts on its
                own click never submits. */}
            <Button type="button" size="sm" onClick={apply}>
              Apply changes
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </DashboardThemeScope>
  );
}
