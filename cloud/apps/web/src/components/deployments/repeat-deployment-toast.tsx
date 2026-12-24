"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";

type DeploymentObservation = {
  activeReleaseIdentity: string | null;
  activeRevision: string | null;
  operationUpdatedAt: string | null;
  operationIsLive: boolean;
};

export function RepeatDeploymentToast(observation: DeploymentObservation) {
  const previous = useRef(observation);
  const { activeReleaseIdentity, activeRevision, operationUpdatedAt, operationIsLive } =
    observation;

  useEffect(() => {
    const before = previous.current;
    previous.current = {
      activeReleaseIdentity,
      activeRevision,
      operationUpdatedAt,
      operationIsLive,
    };
    if (
      activeReleaseIdentity &&
      before.activeReleaseIdentity === activeReleaseIdentity &&
      before.activeRevision === activeRevision &&
      before.operationIsLive &&
      operationIsLive &&
      before.operationUpdatedAt &&
      operationUpdatedAt &&
      before.operationUpdatedAt !== operationUpdatedAt
    ) {
      toast.info("Deployment already live", {
        description: `Deployment ${activeReleaseIdentity.slice(0, 8)} is already live. No new deployment was created.`,
      });
    }
  }, [activeReleaseIdentity, activeRevision, operationUpdatedAt, operationIsLive]);

  return null;
}
