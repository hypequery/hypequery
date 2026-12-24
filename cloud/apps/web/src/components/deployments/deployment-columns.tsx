import Link from "next/link";
import { RiLoader4Line as LoaderCircle } from "@remixicon/react";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import type { DeploymentReleaseSummary } from "@/lib/deployments/overview";
import { humanizeDatasetName } from "@/lib/datasets/labels";
import { isDeploymentOperationInProgress } from "@/lib/control-plane/deployment-operation-status";
import { releaseDateFormatter, releaseLabel } from "@/lib/deployments/release-summary";

export type DeploymentRow = DeploymentReleaseSummary & { deploymentLabel: string };

export function deploymentColumns({
  activeReleaseIdentity,
  canManage,
  onSelect,
}: {
  activeReleaseIdentity?: string;
  canManage: boolean;
  onSelect: (release: DeploymentReleaseSummary) => void;
}): ColumnDef<DeploymentRow>[] {
  return [
    {
      accessorKey: "deploymentLabel",
      header: "Release",
      cell: ({ row }) => <ReleaseIdentity release={row.original} />,
    },
    {
      accessorKey: "createdAt",
      header: "Deployed",
      meta: { className: "hidden sm:table-cell" },
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-base text-muted-foreground">
          {releaseDateFormatter.format(new Date(row.original.createdAt))}
        </span>
      ),
    },
    {
      id: "datasets",
      header: "Datasets",
      meta: { className: "hidden lg:table-cell" },
      cell: ({ row }) => <DatasetSummary release={row.original} />,
    },
    {
      id: "status",
      header: () => <span className="block text-right">Status</span>,
      cell: ({ row }) => (
        <DeploymentStatus
          release={row.original}
          active={row.original.releaseIdentity === activeReleaseIdentity}
          canManage={canManage}
          onSelect={onSelect}
        />
      ),
    },
  ];
}

function ReleaseIdentity({ release }: { release: DeploymentRow }) {
  // A release is named by its short hash; the draft it came from says what it is.
  const name =
    release.version?.draftName ??
    (release.source === "code" ? "CLI deploy" : release.version ? "Published" : "Deploy");
  return (
    <div className="min-w-0 space-y-1">
      <p className="flex min-w-0 items-center gap-2 text-base">
        <span className="inline-flex shrink-0 items-center gap-1">
          <code className="font-mono font-medium text-foreground">{release.deploymentLabel}</code>
          <CopyButton
            value={release.releaseIdentity}
            label={`Copy release ID ${release.deploymentLabel}`}
            iconOnly
          />
        </span>
        <span className="truncate text-muted-foreground">{name}</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-text-dim">
        {/* The app is the usual source, so only a CLI deploy is marked. */}
        {release.source === "code" ? <span>CLI</span> : null}
        {release.version ? (
          <Link
            href={`/deployments/versions/${release.version.label}`}
            className="hover:text-foreground"
          >
            Compare
          </Link>
        ) : null}
        {release.hasRelease ? (
          <Link
            href={`/datasets?deployment=${release.releaseIdentity}`}
            className="hover:text-foreground"
          >
            View source
          </Link>
        ) : null}
        {/* Phone width drops the Deployed column; keep the date with the release. */}
        <span className="basis-full sm:hidden">
          {releaseDateFormatter.format(new Date(release.createdAt))}
        </span>
      </div>
    </div>
  );
}

function DatasetSummary({ release }: { release: DeploymentRow }) {
  if (!release.hasRelease || !release.datasetNames.length)
    return <span className="text-base text-text-dim">—</span>;
  const names = release.datasetNames.map(humanizeDatasetName);
  return (
    <p title={names.join(", ")} className="max-w-56 truncate text-base text-foreground">
      {names[0]}
      {names.length > 1 ? <span className="text-text-dim"> +{names.length - 1}</span> : null}
    </p>
  );
}

function DeploymentStatus({
  release,
  active,
  canManage,
  onSelect,
}: {
  release: DeploymentRow;
  active: boolean;
  canManage: boolean;
  onSelect: (release: DeploymentReleaseSummary) => void;
}) {
  const inProgress = release.operationStatus
    ? isDeploymentOperationInProgress(release.operationStatus)
    : false;
  const operationLabel =
    release.operationStatus === "uploading"
      ? "Uploading"
      : release.operationStatus === "validating"
        ? "Validating"
        : "Activating";
  return (
    <div aria-live="polite" className="flex min-w-24 justify-end">
      {active ? (
        <span className="inline-flex h-6 items-center rounded-full bg-success/10 px-2.5 text-base font-medium text-success">
          Live
        </span>
      ) : inProgress && canManage && release.hasRelease ? (
        // The button stays where it was, busy, while the release goes live.
        <ActivationButton release={release} onSelect={onSelect} busy={`${operationLabel}…`} />
      ) : inProgress ? (
        <span className="inline-flex h-8 items-center gap-1.5 px-3 text-base text-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {operationLabel}
        </span>
      ) : release.operationStatus === "failed" ? (
        <div className="flex max-w-64 flex-col items-end py-1">
          <div className="flex items-center gap-2">
            <span className="text-base text-destructive">Failed</span>
            {canManage && release.hasRelease ? (
              <ActivationButton release={release} onSelect={onSelect} />
            ) : null}
          </div>
          {release.operationError ? (
            <p className="mt-0.5 max-w-64 truncate text-base text-text-dim">
              {release.operationError}
            </p>
          ) : null}
        </div>
      ) : canManage && release.hasRelease ? (
        <ActivationButton release={release} onSelect={onSelect} />
      ) : null}
    </div>
  );
}

function ActivationButton({
  release,
  onSelect,
  busy,
}: {
  release: DeploymentRow;
  onSelect: (release: DeploymentReleaseSummary) => void;
  /** What it's doing while the release is uploading, validating or activating. */
  busy?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={Boolean(busy)}
      loadingText={busy}
      aria-label={`Make ${releaseLabel(release)} live`}
      onClick={() => onSelect(release)}
    >
      Make live
    </Button>
  );
}
