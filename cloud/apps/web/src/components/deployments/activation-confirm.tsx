"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { RequestError, requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { ReleaseDashboardBreakage } from "./dashboard-breakage-report";

export type DeploymentActivationRelease = {
  readonly label: string;
  readonly releaseIdentity: string;
  readonly wasActive: boolean;
};

const ACTIVATION_FAILED = "Could not update the live deployment.";

export function DeploymentActivationConfirm({
  release,
  expectedRevision,
  endpoint = "/api/deployments/activate",
  onDone,
  onCancel,
}: {
  release: DeploymentActivationRelease;
  endpoint?: string;
  expectedRevision: string | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const activating = useAsyncAction({ fallback: ACTIVATION_FAILED });
  // An error belongs to the release it was about.
  const [errorFor, setErrorFor] = useState(release.releaseIdentity);
  if (errorFor !== release.releaseIdentity) {
    setErrorFor(release.releaseIdentity);
    activating.reset();
  }

  const activate = () =>
    activating.run(async () => {
      try {
        await requestJson(
          endpoint,
          withJson("POST", { releaseIdentity: release.releaseIdentity, expectedRevision }),
          { fallback: ACTIVATION_FAILED },
        );
      } catch (failure) {
        // Production moved on: show what is live now beside the message.
        if (failure instanceof RequestError && failure.status === 409) router.refresh();
        throw failure;
      }
      onDone();
      router.refresh();
    });

  return (
    <div>
      <div className="flex flex-col gap-4 bg-bg-alt px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-base font-medium text-foreground">Make {release.label} live?</p>
          <p className="mt-1 text-base text-muted-foreground">
            Makes this release live
            {release.wasActive ? " again" : ""}. Newer releases stay available.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCancel}
            disabled={activating.running}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            loading={activating.running}
            loadingText="Making live…"
            onClick={() => void activate()}
          >
            Make live
          </Button>
        </div>
      </div>

      {/* The dashboards this release would break, before it goes live. */}
      <div className="mt-3 empty:hidden">
        <ReleaseDashboardBreakage release={release.releaseIdentity} />
      </div>
      {activating.error ? <ErrorNotice message={activating.error} className="mt-3" /> : null}
    </div>
  );
}
