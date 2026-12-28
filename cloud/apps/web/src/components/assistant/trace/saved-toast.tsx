"use client";

import { toast } from "sonner";
import { RiCheckboxCircleLine as Saved } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { fixDiff, type Fix } from "@/lib/chat-record/fix";

/** "Saved to draft …" with Open draft and, while it still applies, Undo. */
export function toastSaved(input: {
  draftName: string;
  fix: Fix;
  open: () => void;
  undo: () => void;
}) {
  const change = fixDiff(input.fix).lines[0]?.replace(/^\+ /, "");
  // Our own layout: Sonner's inline action and cancel squeezed beside the title and ran off
  // the edge.
  toast.custom((id) => (
    <div
      role="status"
      data-slot="saved-toast"
      className="flex w-[356px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-card p-3 text-base"
    >
      <div className="flex items-start gap-2">
        <Saved aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <div className="min-w-0">
          <p className="font-medium text-foreground">Saved to draft {input.draftName}</p>
          {change ? (
            <p className="break-words font-mono text-sm text-muted-foreground">{change}</p>
          ) : null}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2.5 text-muted-foreground"
          onClick={() => {
            toast.dismiss(id);
            input.undo();
          }}
        >
          Undo
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5"
          onClick={() => {
            toast.dismiss(id);
            input.open();
          }}
        >
          Open draft
        </Button>
      </div>
    </div>
  ));
}
