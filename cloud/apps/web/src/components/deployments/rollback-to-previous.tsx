"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson, RequestError, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { ReleaseDashboardBreakage } from "./dashboard-breakage-report";

const ROLLBACK_FAILED = "Could not roll back Production.";

/** One-click undo to the release that was live before the current one. */
export function RollbackToPrevious({
  version,
  release,
  expectedRevision,
}: {
  /** Addresses the rollback API; never shown. */
  version: string;
  /** What the button names: the release's short hash. */
  release: string;
  expectedRevision: string;
}) {
  const router = useRouter();
  // Frozen when the confirmation opens; page refreshes never retarget a reviewed rollback.
  const [confirming, setConfirming] = useState<{
    version: string;
    release: string;
    expectedRevision: string;
  } | null>(null);
  const rolling = useAsyncAction({ fallback: ROLLBACK_FAILED });

  const rollBack = (reviewed: NonNullable<typeof confirming>) =>
    rolling.run(async () => {
      try {
        await requestJson(
          `/api/deployments/versions/${reviewed.version}/rollback`,
          withJson("POST", { expectedRevision: reviewed.expectedRevision }),
          { fallback: ROLLBACK_FAILED },
        );
      } catch (failure) {
        // A publication since the confirmation opened refuses the rollback: review it again.
        if (failure instanceof RequestError && failure.status === 409) {
          setConfirming(null);
          router.refresh();
        }
        throw failure;
      }
      setConfirming(null);
      router.refresh();
    });

  return (
    <div className="space-y-3">
      {confirming ? (
        <div className="flex flex-col gap-4 bg-bg-alt px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-base font-medium text-foreground">
              Roll back to <span className="font-mono">{confirming.release}</span>?
            </p>
            <p className="mt-1 text-base text-muted-foreground">
              Makes it live again. Later releases stay in history and open drafts are kept.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={rolling.running}
              onClick={() => setConfirming(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              loading={rolling.running}
              loadingText="Rolling back…"
              onClick={() => void rollBack(confirming)}
            >
              Roll back
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            rolling.reset();
            setConfirming({ version, release, expectedRevision });
          }}
        >
          Roll back to <span className="font-mono">{release}</span>
        </Button>
      )}
      {/* The dashboards rolling back would break, while the rollback is confirmed. */}
      {confirming ? (
        <div className="empty:hidden">
          <ReleaseDashboardBreakage version={confirming.version} />
        </div>
      ) : null}
      {rolling.error ? <ErrorNotice message={rolling.error} /> : null}
    </div>
  );
}
