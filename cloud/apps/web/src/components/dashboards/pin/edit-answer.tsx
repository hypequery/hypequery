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
  const [fields, setFields] = useState<Fields | null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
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
        hint={loading ? "Loading the fields…" : problem}
        keepOpen
        onSelect={async () => {
          // Not disabled while it loads: that would take the focus off it.
          if (loading) return;
          setLoading(true);
          const loaded = fields ?? (await loadFields());
          setLoading(false);
          if (typeof loaded === "string") return setProblem(loaded);
          setProblem(null);
          setFields(loaded);
          menu.close();
          setOpen(true);
        }}
      >
        Edit chart, fields or filters
      </AnswerMenuItem>
      {fields ? (
        <DashboardSourceProvider source={source}>
          <TileEditor
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              // Back to the menu's button: the dialog opened from a menu that has closed.
              if (!next) menu.focusTrigger();
            }}
            fields={fields.fields}
            catalog={fields.catalog}
            initial={tile}
            saveLabel="Show"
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
