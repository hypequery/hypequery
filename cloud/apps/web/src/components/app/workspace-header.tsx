"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const WorkspaceHeaderLoadingTarget = createContext<HTMLElement | null>(null);

/**
 * Says a page is loading, for screen readers only: the page's own skeleton
 * shows it, and a bar in the header beside Connect only flickered.
 */
export function WorkspaceHeaderLoading() {
  const target = useContext(WorkspaceHeaderLoadingTarget);
  return target
    ? createPortal(
        <div role="status" aria-label="Loading page" aria-busy="true" className="sr-only">
          Loading page
        </div>,
        target,
      )
    : null;
}

export const WorkspaceHeaderTargets = createContext<{
  context: HTMLElement | null;
  actions: HTMLElement | null;
} | null>(null);

/** Keep page controls in the shell header while retaining their page state. */
export function WorkspaceHeaderContent({
  context,
  actions,
}: {
  context: ReactNode;
  actions: ReactNode;
}) {
  const targets = useContext(WorkspaceHeaderTargets);
  if (!targets) {
    return (
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        {context}
        {actions}
      </header>
    );
  }
  return (
    <>
      {targets.context ? createPortal(context, targets.context) : null}
      {targets.actions ? createPortal(actions, targets.actions) : null}
    </>
  );
}
