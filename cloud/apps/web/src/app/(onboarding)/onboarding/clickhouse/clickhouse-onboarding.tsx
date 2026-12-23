"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RiDatabase2Line as DatabaseIcon, RiFileUploadLine as FileIcon } from "@remixicon/react";
import { ClickHouseConnectionSummary } from "@/components/clickhouse/clickhouse-connection-summary";
import { ClickHouseConnectionForm } from "@/components/clickhouse/clickhouse-connection-form";
import { OnboardingFormSkeleton } from "@/components/onboarding/onboarding-form-skeleton";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { useClickHouseConnection } from "@/components/clickhouse/use-clickhouse-connection";
import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import {
  OnboardingActions,
  OnboardingBackButton,
} from "@/components/onboarding/onboarding-actions";
import { ONBOARDING_PRIMARY, ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import { Button } from "@/components/ui/button";
import { ChoiceButton } from "@/components/ui/choice-button";
import { Skeleton } from "@/components/ui/skeleton";
import { UploadsPanel } from "@/components/uploads/uploads-panel";
import { useUploads } from "@/components/uploads/use-uploads";
import type { UploadAvailability } from "@/lib/uploads/availability";

function requestedReturnPath() {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("returnTo") === "/datasets"
    ? "/datasets"
    : null;
}

/** The step's heading: a choice between the two ways to add data, or the one picked. */
export function onboardingHeading(mode: "choose" | "connect" | "upload"): {
  title: string;
  description?: string;
} {
  if (mode === "choose") return { title: "Add your data" };
  return { title: mode === "upload" ? "Upload CSV files" : "Connect ClickHouse" };
}

/** Holds the choice's shape while the saved connection loads, so nothing jumps. */
function ChoiceSkeleton() {
  return (
    <div role="status" aria-label="Loading form" className="mt-6 space-y-3">
      <span className="sr-only">Loading…</span>
      {[0, 1].map((item) => (
        <Skeleton key={item} className="h-[68px] w-full rounded-lg" />
      ))}
    </div>
  );
}

/** Holds the upload screen's shape: the file list, the drop zone, the note and the footer. */
function UploadSkeleton() {
  return (
    <div role="status" aria-label="Loading files" className="mt-6">
      <span className="sr-only">Loading…</span>
      <div className="space-y-5">
        <Skeleton className="h-[68px] w-full rounded-lg" />
        <Skeleton className="h-[120px] w-full rounded-lg" />
        <Skeleton className="h-4 w-44" />
      </div>
      <div className="mt-6 flex items-center justify-between pt-2">
        <Skeleton className="h-10 w-16" />
        <Skeleton className="h-10 w-28" />
      </div>
    </div>
  );
}

/** Upload files instead of connecting; continues once one has loaded. */
function UploadStep({
  availability,
  advancing,
  onContinue,
  onBack,
}: {
  availability: UploadAvailability;
  advancing: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  const uploads = useUploads();
  const connected = Boolean(uploads.list?.connected);
  return (
    <div className="mt-6">
      <UploadsPanel uploads={uploads} availability={availability} />
      <OnboardingActions className="mt-6" back={<OnboardingBackButton onClick={onBack} />}>
        <Button
          type="button"
          className={ONBOARDING_PRIMARY}
          disabled={!connected}
          loading={advancing}
          loadingText="Continuing…"
          onClick={onContinue}
        >
          Continue
        </Button>
      </OnboardingActions>
      {!connected ? (
        <p className="mt-3 text-right text-base text-muted-foreground">
          Continue once a file has loaded.
        </p>
      ) : null}
    </div>
  );
}

export function ClickHouseOnboarding({
  uploads,
  initialMode = "choose",
  savedOrigin = null,
}: {
  uploads: UploadAvailability | null;
  /** `upload` when the user arrived from a CSV invite (`?source=csv`). */
  initialMode?: "choose" | "upload";
  /** The project's saved connection, read on the server, so loading has the right shape. */
  savedOrigin?: "upload" | "clickhouse" | null;
}) {
  const router = useRouter();
  const [advancing, setAdvancing] = useState(false);
  const [mode, setMode] = useState<"choose" | "connect" | "upload">(initialMode);
  const continueToNext = () => {
    void trackOnboarding({ step: "clickhouse", event: "completed" });
    setAdvancing(true);
    router.push(requestedReturnPath() ?? "/chat");
  };
  const backToWorkspace = () => router.push(requestedReturnPath() ?? "/onboarding/organisation");
  const clickhouse = useClickHouseConnection({ onSaved: continueToNext });
  const saved = clickhouse.savedConnection;
  // Until the client has loaded it, the server's read of the connection decides.
  const origin = clickhouse.loadingExisting
    ? savedOrigin
    : saved
      ? saved.origin === "upload"
        ? "upload"
        : "clickhouse"
      : null;
  // An upload project keeps uploading; a project with its own ClickHouse never sees uploads.
  const effectiveMode =
    origin === "upload" && uploads ? "upload" : origin || !uploads ? "connect" : mode;
  // An upload project never saw the choice: Back goes to the workspace step, like the choice's.
  const backFromUpload = origin === "upload" ? backToWorkspace : () => setMode("choose");

  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        step={2}
        title={onboardingHeading(effectiveMode).title}
        description={onboardingHeading(effectiveMode).description}
      />
      {clickhouse.loadingExisting ? (
        effectiveMode === "choose" ? (
          <ChoiceSkeleton />
        ) : effectiveMode === "upload" ? (
          <UploadSkeleton />
        ) : (
          <OnboardingFormSkeleton fields={4} />
        )
      ) : effectiveMode === "choose" ? (
        <>
          <div className="mt-6 space-y-3">
            <ChoiceButton
              icon={DatabaseIcon}
              title="Connect your ClickHouse"
              description="Read-only access to a database you run."
              onClick={() => setMode("connect")}
            />
            <ChoiceButton
              icon={FileIcon}
              title="Upload CSV files"
              description="No database yet? We host your files."
              onClick={() => setMode("upload")}
            />
          </div>
          <OnboardingActions
            className="mt-6"
            back={<OnboardingBackButton onClick={backToWorkspace} />}
          />
        </>
      ) : effectiveMode === "upload" && uploads ? (
        <UploadStep
          availability={uploads}
          advancing={advancing}
          onContinue={continueToNext}
          onBack={backFromUpload}
        />
      ) : saved && !clickhouse.replacing ? (
        <ClickHouseConnectionSummary
          connection={saved}
          access={clickhouse.savedAccess}
          advancing={advancing}
          onReplace={() => clickhouse.setReplacing(true)}
          onContinue={continueToNext}
          onBack={backToWorkspace}
          className="mt-6"
        />
      ) : (
        <ClickHouseConnectionForm
          form={clickhouse.form}
          connection={clickhouse.connection}
          connectionIsCurrent={clickhouse.connectionIsCurrent}
          connected={clickhouse.connected}
          selection={clickhouse.selection}
          onSelectionChange={clickhouse.setSelection}
          grantsCurrent={clickhouse.grantsCurrent}
          advancing={advancing || clickhouse.saving}
          savedConnection={Boolean(saved)}
          onSubmit={clickhouse.saveConnection}
          submitLabel="Save connection"
          onTest={clickhouse.testConnection}
          className="mt-6"
          framed={false}
          onBack={() =>
            saved ? clickhouse.setReplacing(false) : uploads ? setMode("choose") : backToWorkspace()
          }
        />
      )}
      {effectiveMode === "upload" || clickhouse.loadingExisting ? null : (
        <p className="mt-6 text-base leading-relaxed text-muted-foreground">
          We read table metadata, a small sample of rows and the shape of recent queries to suggest
          a model. You can change what the assistant sees later in Settings.
        </p>
      )}
    </div>
  );
}
