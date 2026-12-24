"use client";

import type { ReactNode } from "react";
import { ResizablePanes } from "@/components/ui/resizable-panes";

/** Both panes share one draft and conversation; resizing never changes their selection. */
export function DraftWorkspacePanes({
  chat,
  content,
  split,
}: {
  chat: ReactNode;
  content: ReactNode;
  split: boolean;
}) {
  return (
    <ResizablePanes
      split={split}
      first={chat}
      second={content}
      storageKey="hypequery:pane-width:draft-workspace"
      labels={{
        first: "Draft conversation",
        second: "Draft review",
        separator: "Resize chat and review panes",
      }}
    />
  );
}
