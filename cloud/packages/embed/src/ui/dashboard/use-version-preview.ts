"use client";

import { useState } from "react";
import type { AnalysisDocument } from "./lib/document";
import type { DashboardSource } from "./source";

/** The earlier version being looked at; its document is null while it is read. */
type Viewing = { readonly revision: number; readonly document: AnalysisDocument | null };

/** The version history: closed, or open on the current version or an earlier one. */
type History = { readonly open: false } | { readonly open: true; readonly viewing: Viewing | null };

const CLOSED: History = { open: false };
const CURRENT: History = { open: true, viewing: null };

/** Version history, where the source keeps versions: an earlier version previews read-only. */
export function useVersionPreview(dashboardId: string, read: DashboardSource["versions"]) {
  const [history, setHistory] = useState<History>(CLOSED);
  const viewing = history.open ? history.viewing : null;
  const backToCurrent = () => setHistory((now) => (now.open ? CURRENT : now));
  return {
    open: history.open,
    viewing,
    preview: viewing?.document ?? null,
    toggle: () => setHistory((now) => (now.open ? CLOSED : CURRENT)),
    backToCurrent,
    /** Previews a version; null goes back to the current one. */
    view: (revision: number | null) => {
      if (revision === null || !read) return backToCurrent();
      setHistory({ open: true, viewing: { revision, document: null } });
      // Only the version still asked for lands: another may have been picked while it was read.
      const settle = (next: Viewing | null) =>
        setHistory((now) =>
          now.open && now.viewing?.revision === revision ? { open: true, viewing: next } : now,
        );
      read.read(dashboardId, revision).then(
        (document) => settle({ revision, document }),
        () => settle(null),
      );
    },
  };
}
