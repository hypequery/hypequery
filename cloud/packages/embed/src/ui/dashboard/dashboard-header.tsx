"use client";

import { useState, type ReactNode } from "react";
import { Button } from "../button";
import { InlineTitle } from "./inline-title";

/** The title, renamed by clicking it, quiet facts beside it, and the page's actions. */
export function DashboardHeader({
  title,
  canEdit,
  busy,
  onRename,
  label = "Dashboard title",
  meta,
  children,
}: {
  title: string;
  canEdit: boolean;
  busy: boolean;
  onRename: (title: string) => void;
  /** The title field's name, e.g. "Analysis title". */
  label?: string;
  /** Beside the title, as quiet text: who shared it, when it last ran. */
  meta?: ReactNode;
  /** "Edit with chat", Add tile, Refresh and the actions menu. */
  children?: ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <header className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-0.5 sm:px-6">
      <div className="flex min-w-0 flex-1 basis-full items-center text-base sm:basis-auto">
        {renaming ? (
          <div className="-ml-[9px] min-w-0 flex-1 sm:max-w-sm">
            <InlineTitle
              label={label}
              value={title}
              className="h-8 text-lg font-semibold"
              onDone={(next) => {
                setRenaming(false);
                if (next && next !== title) onRename(next);
              }}
            />
          </div>
        ) : canEdit ? (
          // The title itself is the control: click it to rename, as in a document. Pulled
          // left by its padding, so the text lines up with the filter bar and tiles.
          <h1 className="-ml-1.5 min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`${title}, rename`}
              disabled={busy}
              className="h-8 max-w-full cursor-text justify-start px-1.5 text-lg font-semibold hover:bg-bg-alt"
              onClick={() => setRenaming(true)}
            >
              <span className="truncate">{title}</span>
            </Button>
          </h1>
        ) : (
          <h1 className="min-w-0 truncate text-lg font-semibold text-foreground">{title}</h1>
        )}
        {meta ? (
          <div className="flex min-w-0 shrink items-center gap-2 px-1 text-base text-muted-foreground [&>*]:truncate">
            {meta}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1 print:hidden">{children}</div>
    </header>
  );
}
