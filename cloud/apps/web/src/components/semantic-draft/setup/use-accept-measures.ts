"use client";

import { useEffect, useRef } from "react";
import { confirmMeasures } from "@/components/semantic-draft/checks/confirm-measures";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { useAsyncAction } from "@/lib/client/use-async-action";

type Measures = Parameters<typeof confirmMeasures>[1];

/**
 * Accepts held measures, verified by the member or not, then saves the draft.
 * Confirming is all that held them, so the save checks again on the server with
 * the stored results, and nothing reruns against ClickHouse here.
 */
export function useAcceptMeasures(model: DraftWorkingCopy) {
  // Confirming moves the revision, so the save after it needs the newest model.
  const latest = useRef(model);
  useEffect(() => {
    latest.current = model;
  });
  const action = useAsyncAction();
  const accept = (measures: Measures, as: "verified" | "unverified") =>
    void action.run(
      async () => {
        const { deploymentDraftId, draftIdentity } = model.state!;
        await confirmMeasures(deploymentDraftId, measures, undefined, as === "verified");
        const saved = draftIdentity
          ? await latest.current.doSave(draftIdentity, { quiet: true })
          : null;
        await latest.current.reload();
        if (!saved)
          throw new Error("Accepted, but the draft couldn't be saved yet. Check again to retry.");
      },
      { key: as },
    );
  return { ...action, accept };
}
