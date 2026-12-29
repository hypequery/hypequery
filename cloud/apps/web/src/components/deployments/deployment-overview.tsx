"use client";

import { useMemo, useState } from "react";
import { DeploymentActivationConfirm } from "@/components/deployments/activation-confirm";
import { deploymentColumns, type DeploymentRow } from "@/components/deployments/deployment-columns";
import { RepeatDeploymentToast } from "@/components/deployments/repeat-deployment-toast";
import { useDeploymentStatusRefresh } from "@/components/deployments/use-deployment-status-refresh";
import { DataTable } from "@/components/ui/data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  DeploymentOverview as DeploymentOverviewData,
  DeploymentReleaseSummary,
} from "@/lib/deployments/overview";
import { isDeploymentOperationInProgress } from "@/lib/control-plane/deployment-operation-status";
import { NEEDS_EVERY_DATASET_TO_PUBLISH } from "@/lib/dataset-access/copy";
import { releaseLabel } from "@/lib/deployments/release-summary";

export type ReleaseView = "all" | "versions";

export function DeploymentOverview({
  initialOverview,
  canManage,
  limited = false,
  initialView = "all",
}: {
  initialOverview: DeploymentOverviewData;
  canManage: boolean;
  /** Dataset limits, not their role, are what stops them. */
  limited?: boolean;
  /** `versions` shows only releases that were published (not only deployed). */
  initialView?: ReleaseView;
}) {
  const [selected, setSelected] = useState<DeploymentReleaseSummary | null>(null);
  const hasInProgressDeployment = initialOverview.releases.some((release) =>
    release.operationStatus ? isDeploymentOperationInProgress(release.operationStatus) : false,
  );
  const activeRelease = initialOverview.releases.find(
    (release) => release.releaseIdentity === initialOverview.current?.releaseIdentity,
  );

  useDeploymentStatusRefresh({
    revision: initialOverview.current?.revision ?? null,
    inProgress: hasInProgressDeployment,
  });

  const rows = useMemo<DeploymentRow[]>(
    () =>
      initialOverview.releases.map((release) => ({
        ...release,
        deploymentLabel: release.releaseIdentity.slice(0, 8),
      })),
    [initialOverview.releases],
  );
  const versions = useMemo(() => rows.filter((row) => row.version), [rows]);
  const columns = useMemo(
    () =>
      deploymentColumns({
        activeReleaseIdentity: initialOverview.current?.releaseIdentity,
        canManage,
        onSelect: setSelected,
      }),
    [canManage, initialOverview],
  );

  return (
    <div className="w-full">
      <RepeatDeploymentToast
        activeReleaseIdentity={initialOverview.current?.releaseIdentity ?? null}
        activeRevision={initialOverview.current?.revision ?? null}
        operationUpdatedAt={activeRelease?.operationUpdatedAt ?? null}
        operationIsLive={activeRelease?.operationStatus === "live"}
      />
      {selected ? (
        <div>
          <DeploymentActivationConfirm
            release={{
              label: releaseLabel(selected),
              releaseIdentity: selected.releaseIdentity,
              wasActive: selected.wasActive,
            }}
            expectedRevision={initialOverview.current?.revision ?? null}
            onCancel={() => setSelected(null)}
            onDone={() => setSelected(null)}
          />
        </div>
      ) : null}
      <Tabs defaultValue={initialView}>
        <TabsList aria-label="Releases shown">
          <TabsTrigger value="all">All releases ({rows.length})</TabsTrigger>
          <TabsTrigger value="versions">Published ({versions.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="all" className="pt-3">
          <DataTable columns={columns} data={rows} pageSize={10} emptyMessage="No releases yet." />
        </TabsContent>
        <TabsContent value="versions" className="pt-3">
          <DataTable
            columns={columns}
            data={versions}
            pageSize={10}
            emptyMessage="Nothing has been published yet."
          />
        </TabsContent>
      </Tabs>
      {!canManage ? (
        <p className="px-3 py-3 text-base text-text-dim">
          {limited
            ? NEEDS_EVERY_DATASET_TO_PUBLISH
            : "Developers, admins and owners can make releases live."}
        </p>
      ) : null}
    </div>
  );
}
