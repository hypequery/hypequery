"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errorMessage } from "@/lib/client/error-message";
import { useServerSeeded } from "@/lib/client/use-server-seeded";
import {
  readPublishedSnapshot,
  VERSION_LOAD_FAILED,
  type PublishedVersion,
} from "@/lib/deployments/client/version-history";
import { publishedOn, shortId } from "@/lib/deployments/client/version-name";
import { VersionChanges } from "./version-changes";
import { VersionDatasets } from "./version-datasets";

/** The Select's value for the release on its own. */
const NO_COMPARISON = "none";

/**
 * One published release, read-only: what it is, what changed since another
 * release (Live, unless this one is), and its contract.
 */
export function PublishedVersionDetail({
  version,
  versions,
  currentVersion,
}: {
  version: PublishedVersion;
  versions: readonly PublishedVersion[];
  currentVersion: string | null;
}) {
  const [compareTo, setCompareTo] = useState(
    currentVersion !== version.label ? (currentVersion ?? NO_COMPARISON) : NO_COMPARISON,
  );
  const loaded = useServerSeeded(
    `${version.label}:${compareTo}`,
    undefined,
    async (signal) => {
      const [snapshot, comparison] = await Promise.all([
        readPublishedSnapshot(version.label, signal),
        compareTo === NO_COMPARISON ? null : readPublishedSnapshot(compareTo, signal),
      ]);
      return { snapshot, comparison };
    },
    (failure) => errorMessage(failure, VERSION_LOAD_FAILED),
  );
  const error = loaded.current?.error;
  const { snapshot, comparison } = loaded.current?.value ?? {};
  return (
    <div className="min-w-0 space-y-5">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-base text-text-dim">
        <Link href="/deployments?view=versions" className="hover:text-foreground">
          Releases
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className="font-mono text-foreground">
          {shortId(version)}
        </span>
      </nav>
      <header className="space-y-2">
        <h1 className="text-xl font-semibold">
          <span className="font-mono">{shortId(version)}</span>
          {currentVersion === version.label ? " · Live" : ""}
        </h1>
        <p className="text-base text-text-dim">
          Published {publishedOn(version)}. Read-only snapshot. To make it live again, use Make live
          on{" "}
          <Link href="/deployments" className="underline underline-offset-2 hover:text-foreground">
            Releases
          </Link>
          .
        </p>
      </header>
      <Button asChild size="sm" variant="outline" className="w-fit">
        <Link href={`/datasets?deployment=${encodeURIComponent(version.releaseIdentity)}`}>
          Open in Data Model
        </Link>
      </Button>
      <dl className="grid min-w-0 gap-2 text-base sm:grid-cols-2">
        <div>
          <dt className="text-text-dim">Source</dt>
          <dd>
            {version.source === "chat" ? (version.draftName ?? "Chat draft") : "Code deployment"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-text-dim">Release identity</dt>
          <dd className="break-all font-mono">{version.releaseIdentity}</dd>
        </div>
        {snapshot ? (
          <div>
            <dt className="text-text-dim">Deployment contract</dt>
            <dd>Version {snapshot.contract.version}</dd>
          </div>
        ) : null}
      </dl>
      <Select value={compareTo} onValueChange={setCompareTo}>
        <SelectTrigger aria-label="Compare from release">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_COMPARISON}>View snapshot only</SelectItem>
          {versions
            .filter((item) => item.label !== version.label)
            .map((item) => (
              <SelectItem key={item.label} value={item.label}>
                {shortId(item)} · {publishedOn(item)}
                {item.label === currentVersion ? " (Live)" : ""} → {shortId(version)}
              </SelectItem>
            ))}
          {currentVersion &&
          currentVersion !== version.label &&
          !versions.some((item) => item.label === currentVersion) ? (
            <SelectItem value={currentVersion}>Live → {shortId(version)}</SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {error ? (
        <ErrorNotice message={error} onRetry={loaded.refresh} />
      ) : !snapshot ? (
        <p role="status" className="text-base text-text-dim">
          Loading version…
        </p>
      ) : (
        <>
          {comparison ? (
            <VersionChanges from={comparison} to={snapshot} />
          ) : (
            <VersionDatasets contract={snapshot.contract} />
          )}
          <details className="min-w-0 text-base">
            <summary className="cursor-pointer">Contract JSON · {shortId(version)}</summary>
            <CopyableCodeBlock
              label={`Contract · ${shortId(version)}`}
              code={JSON.stringify(snapshot.contract, null, 2)}
              language="json"
              className="mt-2"
              bodyClassName="max-h-80"
            />
          </details>
        </>
      )}
    </div>
  );
}
