"use client";

import { useState } from "react";
import { RiEqualizerLine as Change } from "@remixicon/react";
import type { Answer } from "@hypequery/embed/internal/protocol";
import { AnswerMenuItem, useAnswerMenu } from "@hypequery/embed/internal/ui";
import type { AnalysisTile } from "@/lib/analyses/document";
import { readDashboardFields } from "@/lib/dashboards/client";
import type { DashboardView } from "@/lib/dashboards/view";
import { DashboardSourceProvider, TileEditor } from "@hypequery/embed/internal/dashboard";
import { cloudDashboardSource } from "../page/cloud-source";

/** The tile editor previews and lists values through the app's routes, as on a dashboard. */
const source = cloudDashboardSource(true);

type Fields = Pick<DashboardView, "fields" | "catalog">;

/** The editor on the answer: not opened yet, or open and closed again once its fields are read. */
type Editor =
  | { readonly at: "closed" }
  | { readonly at: "loading" }
  | { readonly at: "failed"; readonly message: string }
  | { readonly at: "ready"; readonly fields: Fields; readonly open: boolean };

/** One read per page: the fields change only when something is published. */
let pending: Promise<Fields | string> | null = null;
function loadFields() {
  pending ??= readDashboardFields().then((result) => {
    if (!result.ok) {
      pending = null;
      return result.message;
    }
    return result.value;
  });
  return pending;
}

/**
 * "Edit chart, fields or filters" in a chat answer's menu: the tile
 * editor on the answer, to change its chart, fields, filters or look without
 * asking again. The card shows the change, and "Add to dashboard" pins it as
 * changed.
 */
export function EditAnswer({
  answer,
  onChange,
}: {
  answer: Answer;
  onChange: (answer: Answer) => void;
}) {
  const [editor, setEditor] = useState<Editor>({ at: "closed" });
  const menu = useAnswerMenu();
  const tile = {
    id: answer.answerId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "answer",
    title: answer.title,
    dataset: answer.dataset,
    query: answer.query,
    chart: answer.chart,
  } as AnalysisTile;
  return (
    <>
      {/* In the card's "More actions" menu, open until the fields load, to say if they can't. */}
      <AnswerMenuItem
        icon={<Change aria-hidden />}
        hint={
          editor.at === "loading"
            ? "Loading the fields…"
            : editor.at === "failed"
              ? editor.message
              : null
        }
        keepOpen
        onSelect={async () => {
          // Not disabled while it loads: that would take the focus off it.
          if (editor.at === "loading") return;
          if (editor.at !== "ready") setEditor({ at: "loading" });
          const loaded = await loadFields();
          if (typeof loaded === "string") return setEditor({ at: "failed", message: loaded });
          menu.close();
          setEditor({ at: "ready", fields: loaded, open: true });
        }}
      >
        Edit chart, fields or filters
      </AnswerMenuItem>
      {editor.at === "ready" ? (
        <DashboardSourceProvider source={source}>
          <TileEditor
            open={editor.open}
            onOpenChange={(next) => {
              setEditor({ ...editor, open: next });
              // Back to the menu's button: the dialog opened from a menu that has closed.
              if (!next) menu.focusTrigger();
            }}
            fields={editor.fields.fields}
            catalog={editor.fields.catalog}
            initial={tile}
            title="Edit chart"
            saveLabel="Apply"
            fieldPane
            onSave={(content) =>
              onChange({
                ...answer,
                title: content.title,
                dataset: content.dataset,
                query: content.query,
                chart: content.chart,
                // The card says "· Edited" for a host edit too.
                edited: true,
              })
            }
          />
        </DashboardSourceProvider>
      ) : null}
    </>
  );
}
