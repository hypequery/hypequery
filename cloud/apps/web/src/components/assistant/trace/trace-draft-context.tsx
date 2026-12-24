"use client";

import { createContext, useContext } from "react";

/**
 * The draft a trace is open beside (a flagged answer's trace in a draft's chat).
 * Corrections made from it go to that draft, which reloads after a change, and
 * "Open draft" shows the draft's editor instead of leaving for another page.
 */
export type TraceDraft = {
  readonly draftId: string;
  /** A correction was saved or taken back out of the draft: reload its working copy and chat. */
  readonly onChanged: () => void;
  /** Show the draft's editor (closes the trace). */
  readonly onOpen: () => void;
};

export const TraceDraftContext = createContext<TraceDraft | null>(null);

/** The draft this trace sits beside, or null on Production and on the trace's own page. */
export const useTraceDraft = () => useContext(TraceDraftContext);
