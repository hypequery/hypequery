"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ReleaseDashboardBreakage } from "./dashboard-breakage-report";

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rollBack() {
    if (!confirming) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/deployments/versions/${confirming.version}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A publication since the confirmation opened refuses the rollback (409).
        body: JSON.stringify({ expectedRevision: confirming.expectedRevision }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          setConfirming(null);
          router.refresh();
        }
        throw new Error(result.error ?? "Could not roll back Production.");
      }
      setConfirming(null);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not roll back Production.");
    } finally {
      setBusy(false);
    }
  }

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
              disabled={busy}
              onClick={() => setConfirming(null)}
            >
              Cancel
            </Button>
            <Button size="sm" loading={busy} loadingText="Rolling back…" onClick={rollBack}>
              Roll back
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setError(null);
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
      {error ? <ErrorNotice message={error} /> : null}
    </div>
  );
}
