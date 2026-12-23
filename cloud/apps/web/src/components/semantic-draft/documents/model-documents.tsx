"use client";
import { useEffect, useRef, useState } from "react";
import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import { Skeleton } from "@/components/ui/skeleton";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson } from "@/lib/client/fetch";
import { useDocumentVisible } from "@/lib/client/use-document-visible";
import { usePoll } from "@/lib/client/use-poll";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { BusinessContextDocument } from "./business-context-document";
import { GlossaryDocument } from "./glossary-document";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";

function ModelDocumentsSkeleton() {
  return (
    <section
      role="status"
      aria-label="Loading documents"
      aria-busy="true"
      className="flex flex-col text-base [&_*]:motion-reduce:animate-none"
    >
      <span className="sr-only">Loading documents…</span>
      <div aria-hidden="true" className="space-y-4">
        <Skeleton className="h-5 w-36" />
        {["w-full", "w-4/5", "w-3/5"].map((width) => (
          <div key={width} className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className={`h-4 ${width} max-w-2xl`} />
            <Skeleton className="h-4 w-1/2 max-w-xl" />
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * One of the model's documents, the page the sidebar opened under Documents.
 * Pages you write in; without a save function they read the same, read-only.
 */
export function ModelDocuments({
  datasets,
  profile,
  onSaveProfile,
  document = "business",
}: {
  /** Which document: Business context or the Glossary. */
  document?: DraftDocument;
  datasets: readonly ProtocolDeploymentDatasetAnyVersion[];
  profile: BusinessProfile;
  /** Without it the documents are read-only, as published. */
  onSaveProfile?: (profile: BusinessProfile) => Promise<string | null>;
}) {
  return (
    <div className="flex flex-col text-base">
      {document === "glossary" ? (
        <GlossaryDocument profile={profile} datasets={datasets} onSaveProfile={onSaveProfile} />
      ) : (
        <BusinessContextDocument profile={profile} onSaveProfile={onSaveProfile} />
      )}
    </div>
  );
}

const PROFILE_PATH = "/api/semantic-draft/business-profile";
export const PROFILE_POLL_MS = 5000;

/** Saves against the latest revision; edits arrive one at a time. */
export function DraftModelDocuments({
  model,
  document,
}: {
  model: DraftWorkingCopy;
  document?: DraftDocument;
}) {
  const state = model.state!;
  const latest = useRef(model);
  // The revision the last save produced, for a queued save that starts before the reload renders.
  const savedRevision = useRef(0);
  useEffect(() => {
    latest.current = model;
  });
  return (
    <ModelDocuments
      document={document}
      datasets={state.draft.datasets}
      profile={state.businessProfile}
      onSaveProfile={
        model.readOnly
          ? undefined
          : async (profile) => {
              const current = latest.current;
              const failure = await draftJson<{ revision?: number }>(PROFILE_PATH, {
                draftId: state.deploymentDraftId,
                method: "PATCH",
                json: {
                  revision: Math.max(current.state!.revision, savedRevision.current),
                  profile,
                },
                fallback: "Could not save business context.",
              }).then(
                ({ revision }) => {
                  if (typeof revision === "number") savedRevision.current = revision;
                  return null;
                },
                (error: unknown) => errorMessage(error),
              );
              // Reload either way: another edit may have landed first; unsaved edits are kept.
              await current.reload();
              return failure;
            }
      }
    />
  );
}

export function PublishedModelDocuments({
  datasets,
  document,
  onEdit,
}: {
  datasets: readonly ProtocolDeploymentDatasetAnyVersion[];
  document?: DraftDocument;
  /** Production is read-only: offered to members who can make a draft to change it. */
  onEdit?: () => void;
}) {
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = useDocumentVisible();
  // Follows a publish made elsewhere. A failed read keeps what is shown and tries again.
  const { refresh } = usePoll(visible ? "visible" : null, async (signal) => {
    try {
      const next = await requestJson<{ profile: BusinessProfile }>(PROFILE_PATH, { signal });
      setProfile(next.profile);
      setError(null);
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
    }
    return PROFILE_POLL_MS;
  });
  if (error && !profile)
    return (
      <ErrorNotice
        message={error}
        onRetry={() => {
          setError(null);
          refresh();
        }}
      />
    );
  if (!profile) return <ModelDocumentsSkeleton />;
  return (
    <div className="flex flex-col gap-4">
      {/* Production is what customers and the assistant read: changes go through a draft. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-muted-foreground">
        <span>Read-only on Production.</span>
        {onEdit ? (
          <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={onEdit}>
            Create a draft to edit
          </Button>
        ) : null}
      </div>
      <ModelDocuments datasets={datasets} profile={profile} document={document} />
    </div>
  );
}
