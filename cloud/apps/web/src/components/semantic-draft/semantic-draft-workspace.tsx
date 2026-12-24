"use client";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { DraftWorkingCopyWorkspace } from "./draft-working-copy-workspace";

/**
 * One app draft's chat and editor. The shell's draft switcher chooses the
 * draft and lists the project's drafts; this follows a draft it creates
 * (Start from live) and tells the shell, which lists it.
 */
export function SemanticDraftWorkspace({
  doneHref,
  doneLabel,
  initialDraftId,
  initialState = null,
  shellSelection = false,
  initialView = "chat",
  firstDeployment = false,
}: {
  doneHref: string;
  doneLabel: string;
  initialDraftId: string;
  /** The draft as the page loaded it, so the workspace opens without loading it again. */
  initialState?: DraftState | null;
  shellSelection?: boolean;
  initialView?: "model" | "chat";
  firstDeployment?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useState(initialDraftId);
  const selectDraft = useCallback(
    (id: string) => {
      setSelected(id);
      if (shellSelection)
        router.push(`${pathname}?draft=${encodeURIComponent(id)}`, { scroll: false });
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
    },
    [router, pathname, shellSelection],
  );
  return (
    <DraftWorkingCopyWorkspace
      key={selected}
      draftId={selected}
      initialState={initialState}
      onDraftCreated={selectDraft}
      doneHref={doneHref}
      doneLabel={doneLabel}
      showModelEditor={shellSelection}
      initialView={initialView}
      firstDeployment={firstDeployment}
    />
  );
}
