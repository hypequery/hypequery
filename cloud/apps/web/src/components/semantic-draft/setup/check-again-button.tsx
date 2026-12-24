"use client";

import { RiRefreshLine as Refresh } from "@remixicon/react";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { IconButton } from "@/components/ui/button";

/** Runs the draft's checks afresh, e.g. after something changed in ClickHouse. */
export function CheckAgainButton({
  model,
  disabled = model.busy,
}: {
  model: DraftWorkingCopy;
  disabled?: boolean;
}) {
  return (
    <IconButton
      type="button"
      variant="ghost"
      aria-label="Check again"
      tooltip="Check again"
      className="size-8"
      loading={model.checking}
      disabled={disabled}
      onClick={() => void model.runChecks({ fresh: true })}
    >
      <Refresh aria-hidden className="size-4" />
    </IconButton>
  );
}
